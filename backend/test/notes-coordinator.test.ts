import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { MeetingNotes, NotesTranslationRequest } from '@p01/shared';
import { createLogger } from '../src/log';
import { NotesUsageTotals, runNotesCall } from '../src/session/notes-call';
import { FakeNotesGenerator, FakeNotesTranslator, fakeNotes } from './helpers/fake-services';
import { deferred, err, openHarness, tick, type Harness } from './helpers/fakes';

const dirOf = (h: Harness): string => join(h.deps.config.dataDir, 'sessions', h.session.id);
const statuses = (h: Harness): string[] => h.session.notes.info().variants.map((v) => `${v.language}:${v.status}`);

/** Ends a one-segment meeting that has two notes languages. Default fakes answer immediately. */
async function endedMeeting(opts: Parameters<typeof openHarness>[0] = {}): Promise<Harness> {
  const h = await openHarness({ notesLanguages: ['tr', 'en'], ...opts });
  h.stt.current.final('Merhaba dünya.', 'tr', 0, 1000);
  await tick();
  h.translator.calls[0]?.succeed();
  return h;
}

/** Notes translator whose calls stay pending. */
function manualTranslator() {
  const t = new FakeNotesTranslator();
  const calls: Array<{ req: NotesTranslationRequest; signal?: AbortSignal; result: ReturnType<typeof deferred<MeetingNotes>> }> = [];
  t.impl = (req, options) => {
    const result = deferred<MeetingNotes>();
    calls.push({ req, ...(options?.signal ? { signal: options.signal } : {}), result });
    return result.promise;
  };
  return { t, calls };
}

describe('NotesCoordinator: order and messages', () => {
  it('tr+en: ended(all pending) -> ready(tr) -> status -> ready(en) -> status; ready always precedes its status', async () => {
    const h = await endedMeeting();
    await h.session.end('user');
    await h.session.settled();

    const notesTypes = h.sink.messages.filter((m) => m.type.startsWith('notes.') || m.type === 'session.ended');
    expect(notesTypes.map((m) => m.type)).toEqual(['session.ended', 'notes.ready', 'notes.status', 'notes.ready', 'notes.status']);

    const ended = h.sink.ofType('session.ended')[0]!;
    expect(ended.notes.variants.map((v) => v.status)).toEqual(['pending', 'pending']);
    const ready = h.sink.ofType('notes.ready');
    expect(ready.map((m) => [m.notes.language, m.notes.origin, m.notes.translatedFrom])).toEqual([
      ['tr', 'generated', null],
      ['en', 'translated', 'tr'],
    ]);
    const status = h.sink.ofType('notes.status');
    expect(status[0]!.notes.variants.map((v) => v.status)).toEqual(['ready', 'pending']); // second still pending
    expect(status[1]!.notes.variants.map((v) => v.status)).toEqual(['ready', 'ready']);
    expect(h.notes.calls).toHaveLength(1);
    expect(h.notes.calls[0]!.language).toBe('tr');
    expect(h.notesTranslator.calls).toHaveLength(1);
    expect(h.notesTranslator.calls[0]!.targetLanguage).toBe('en');
    expect(h.notesTranslator.calls[0]!.notes.language).toBe('tr'); // translated from the primary
  });

  it('persists before it announces: files are on disk when notes.ready is sent', async () => {
    const h = await endedMeeting();
    let atReady: { notesJson: boolean; mdHasNotes: boolean } | null = null;
    const original = h.sink.send.bind(h.sink);
    h.sink.send = (m) => {
      if (m.type === 'notes.ready' && m.notes.language === 'tr') {
        atReady = {
          notesJson: existsSync(join(dirOf(h), 'notes.json')),
          mdHasNotes: readFileSync(join(dirOf(h), 'transcript.md'), 'utf8').includes('## Toplantı notları'),
        };
      }
      original(m);
    };
    await h.session.end('user');
    await h.session.settled();
    expect(atReady).toEqual({ notesJson: true, mdHasNotes: true });
    const md = readFileSync(join(dirOf(h), 'notes.md'), 'utf8');
    expect(md).toContain('---'); // both variants in notes.md
    expect(md.match(/^# /gm)).toHaveLength(2);
  });

  it('single language: no translation call is ever made', async () => {
    const h = await endedMeeting({ notesLanguages: ['tr'] });
    await h.session.end('user');
    await h.session.settled();
    expect(h.notesTranslator.calls).toHaveLength(0);
    expect(h.sink.ofType('notes.ready')).toHaveLength(1);
  });

  it('the notes generator never receives translations as input fields beyond the segments (originals + config)', async () => {
    const h = await endedMeeting();
    await h.session.end('user');
    await h.session.settled();
    expect(Object.keys(h.notes.calls[0]!).sort()).toEqual(['config', 'endedAt', 'language', 'segments', 'sessionId', 'startedAt']);
  });
});

describe('NotesCoordinator: single flight and sequencing', () => {
  it('regenerate while the primary is pending: already_pending, no second call', async () => {
    const gen = new FakeNotesGenerator();
    const gate = deferred<MeetingNotes>();
    gen.impl = () => gate.promise;
    const h = await endedMeeting({ notes: gen });
    await h.session.end('user');
    await tick();
    expect(h.session.regenerateNotes()).toBe('already_pending');
    expect(h.session.regenerateNotes()).toBe('already_pending');
    expect(gen.calls).toHaveLength(1);
    gate.resolve(fakeNotes({ sessionId: h.session.id, language: 'tr' }));
    await h.session.settled();
    expect(statuses(h)).toEqual(['tr:ready', 'en:ready']);
  });

  it('the translation starts only after the primary is ready and runs one at a time', async () => {
    const gen = new FakeNotesGenerator();
    const gate = deferred<MeetingNotes>();
    gen.impl = () => gate.promise;
    const { t, calls } = manualTranslator();
    const h = await endedMeeting({ notes: gen, notesTranslator: t });
    await h.session.end('user');
    await tick(5);
    expect(calls).toHaveLength(0);
    gate.resolve(fakeNotes({ sessionId: h.session.id, language: 'tr' }));
    await tick(10);
    expect(calls).toHaveLength(1);
    await vi.waitFor(() => expect(statuses(h)).toEqual(['tr:ready', 'en:pending']));
    calls[0]!.result.resolve({ ...fakeNotes({ sessionId: h.session.id, language: 'en' }), origin: 'translated', translatedFrom: 'tr' });
    await h.session.settled();
    expect(statuses(h)).toEqual(['tr:ready', 'en:ready']);
  });

  it('regenerate while ready: variants go pending and finalNotes empties; in-flight translation is aborted and its result dropped; then all are redone', async () => {
    const { t, calls } = manualTranslator();
    const h = await endedMeeting({ notesTranslator: t });
    await h.session.end('user');
    await tick(10);
    expect(calls).toHaveLength(1); // first translation in flight
    expect(h.session.regenerateNotes()).toBe('started');
    expect(statuses(h)).toEqual(['tr:pending', 'en:pending']);
    expect(h.session.view().finalNotes).toEqual([]);
    expect(calls[0]!.signal!.aborted).toBe(true);
    // the stale translation resolves late and must be ignored
    calls[0]!.result.resolve({ ...fakeNotes({ sessionId: h.session.id, language: 'en' }), title: 'STALE', origin: 'translated', translatedFrom: 'tr' });
    await tick(20);
    expect(calls).toHaveLength(2);
    calls[1]!.result.resolve({ ...fakeNotes({ sessionId: h.session.id, language: 'en' }), title: 'FRESH', origin: 'translated', translatedFrom: 'tr' });
    await h.session.settled();
    expect(h.notes.calls).toHaveLength(2);
    expect(h.session.view().finalNotes.map((n) => n.title)).toEqual(['Fake', 'FRESH']);
    expect(h.sink.ofType('notes.ready').map((m) => m.notes.title)).not.toContain('STALE');
  });
});

describe('NotesCoordinator: failures (§12.10)', () => {
  it('primary fails: failed + error, translated variants not_started, no translation call; the live draft remains the notes.md fallback', async () => {
    const gen = new FakeNotesGenerator();
    gen.impl = async () => {
      throw err('NOTES_REFUSED', false);
    };
    const h = await endedMeeting({ notes: gen });
    h.session.notes.acceptLive(fakeNotes({ sessionId: h.session.id, language: 'tr', kind: 'live', title: 'Draft title' }));
    await h.session.end('user');
    await h.session.settled();
    const [primary, second] = h.session.notes.info().variants;
    expect(primary).toMatchObject({ status: 'failed', error: { code: 'NOTES_REFUSED', retryable: false } });
    expect(second).toMatchObject({ status: 'not_started', error: null });
    expect(h.notesTranslator.calls).toHaveLength(0);
    expect(h.sink.ofType('notes.status').at(-1)!.notes.variants[0]!.status).toBe('failed');
    expect(h.sink.ofType('notes.ready')).toHaveLength(0);
    const md = readFileSync(join(dirOf(h), 'notes.md'), 'utf8');
    expect(md).toContain('# Draft title');
    expect(md).toContain('Taslak (canlı notlar)');
    expect(h.session.view().liveNotes?.title).toBe('Draft title');
  });

  it('unknown errors are generic (no leak); LLM_AUTH_FAILED passes through', async () => {
    const gen = new FakeNotesGenerator();
    gen.impl = async () => {
      throw new Error('boom sk-ant-secret');
    };
    const h = await endedMeeting({ notes: gen, notesLanguages: ['tr'] });
    await h.session.end('user');
    await h.session.settled();
    const info = h.session.notes.info().variants[0]!;
    expect(info).toMatchObject({ status: 'failed', error: { code: 'NOTES_FAILED', retryable: true } });
    expect(JSON.stringify(info)).not.toContain('sk-ant');

    gen.impl = async () => {
      throw err('LLM_AUTH_FAILED', false);
    };
    h.session.regenerateNotes();
    await h.session.settled();
    expect(h.session.notes.info().variants[0]!.error).toMatchObject({ code: 'LLM_AUTH_FAILED' });
  });

  it('translation fails: only that variant failed, primary unaffected; retry via requestNotesLanguage; ready makes no call', async () => {
    const tr = new FakeNotesTranslator();
    tr.impl = async () => {
      throw err('NOTES_TRANSLATION_FAILED', true);
    };
    const h = await endedMeeting({ notesTranslator: tr });
    await h.session.end('user');
    await h.session.settled();
    expect(statuses(h)).toEqual(['tr:ready', 'en:failed']);
    expect(h.session.notes.info().variants[1]!.error).toMatchObject({ code: 'NOTES_TRANSLATION_FAILED', retryable: true });
    expect(h.session.view().finalNotes.map((n) => n.language)).toEqual(['tr']);

    tr.impl = new FakeNotesTranslator().impl;
    expect(h.session.requestNotesLanguage('en')).toBe('started');
    expect(h.session.notes.info().variants[1]!.status).toBe('pending');
    await h.session.settled();
    expect(statuses(h)).toEqual(['tr:ready', 'en:ready']);
    const calls = tr.calls.length;
    expect(h.session.requestNotesLanguage('en')).toBe('ready');
    expect(h.session.requestNotesLanguage('tr')).toBe('ready');
    await h.session.settled();
    expect(tr.calls).toHaveLength(calls); // never paid twice
  });

  it('safety timeout: a generator that ignores the signal is cut off', async () => {
    const out = await runNotesCall(() => new Promise<never>(() => {}), {
      kind: 'final',
      model: 'm',
      log: createLogger({ level: 'error', sink: () => {} }),
      totals: new NotesUsageTotals(),
      timeoutMs: 30,
      timeoutCode: 'NOTES_TIMEOUT',
      failureCode: 'NOTES_FAILED',
    });
    expect(out).toEqual({ ok: false, error: expect.objectContaining({ code: 'NOTES_TIMEOUT', retryable: true }) });
  });
});

describe('NotesCoordinator: add a language after the meeting (POST /notes/:lang)', () => {
  it('rules: not ended -> invalid_state; unsupported language; new language appended to the config, persisted and translated', async () => {
    const h = await endedMeeting({ notesLanguages: ['tr'] });
    expect(h.session.requestNotesLanguage('en')).toBe('invalid_state'); // still running
    expect(h.session.regenerateNotes()).toBe('invalid_state');
    await h.session.end('user');
    await h.session.settled();
    expect(h.session.requestNotesLanguage('de')).toBe('unsupported');
    expect(h.session.requestNotesLanguage('fr' as never)).toBe('unsupported');
    expect(h.session.requestNotesLanguage('en')).toBe('started');
    expect(h.session.config.notesLanguages).toEqual(['tr', 'en']);
    expect(statuses(h)).toEqual(['tr:ready', 'en:pending']);
    await h.session.settled();
    expect(statuses(h)).toEqual(['tr:ready', 'en:ready']);
    const record = JSON.parse(readFileSync(join(dirOf(h), 'session.json'), 'utf8'));
    expect(record.config.notesLanguages).toEqual(['tr', 'en']);
    expect(readFileSync(join(dirOf(h), 'transcript.md'), 'utf8')).toContain('## Meeting notes —');
    const status = h.sink.ofType('notes.status').at(-1)!;
    expect(status.notes.variants.map((v) => v.language)).toEqual(['tr', 'en']);
  });

  it('queued behind a pending primary: 202-style start, translated after the primary', async () => {
    const gen = new FakeNotesGenerator();
    const gate = deferred<MeetingNotes>();
    gen.impl = () => gate.promise;
    const h = await endedMeeting({ notes: gen, notesLanguages: ['tr'] });
    await h.session.end('user');
    await tick();
    expect(h.session.requestNotesLanguage('en')).toBe('started');
    expect(h.notesTranslator.calls).toHaveLength(0);
    gate.resolve(fakeNotes({ sessionId: h.session.id, language: 'tr' }));
    await h.session.settled();
    expect(statuses(h)).toEqual(['tr:ready', 'en:ready']);
    expect(gen.calls).toHaveLength(1);
  });

  it('primary failed or not_started -> invalid_state, even for an existing language', async () => {
    const gen = new FakeNotesGenerator();
    gen.impl = async () => {
      throw err('NOTES_FAILED', true);
    };
    const h = await endedMeeting({ notes: gen });
    await h.session.end('user');
    await h.session.settled();
    expect(h.session.requestNotesLanguage('en')).toBe('invalid_state');
    expect(h.session.requestNotesLanguage('tr')).toBe('invalid_state');
    expect(h.session.regenerateNotes()).toBe('started'); // regenerate is the way out
    await h.session.settled();
  });
});

describe('NotesCoordinator: usage logging', () => {
  it('logs kind, model, ms, tokens and code but never note or transcript text', async () => {
    const lines: string[] = [];
    const gen = new FakeNotesGenerator();
    gen.impl = async (req, options) => {
      options?.onUsage?.({ inputTokens: 1234, outputTokens: 567 });
      return fakeNotes({ sessionId: req.sessionId, language: req.language, title: 'SECRET TITLE', overview: 'SECRET OVERVIEW' });
    };
    const h = await endedMeeting({ notes: gen });
    // swap in a capturing logger
    (h.session as unknown as { log: unknown }).log = createLogger({ level: 'debug', sink: (l) => lines.push(l) });
    const coordinator = h.session.notes as unknown as { deps: { log: unknown } };
    coordinator.deps.log = createLogger({ level: 'debug', sink: (l) => lines.push(l) });
    await h.session.end('user');
    await h.session.settled();
    const calls = lines.map((l) => JSON.parse(l)).filter((l) => l.msg === 'notes call');
    expect(calls.map((c) => c.kind)).toEqual(['final', 'translation']);
    expect(calls[0]).toMatchObject({ model: 'fake-notes', inputTokens: 1234, outputTokens: 567 });
    expect(typeof calls[0].ms).toBe('number');
    const all = lines.join('\n');
    expect(all).not.toContain('SECRET');
    expect(all).not.toContain('Merhaba dünya');
    expect(h.session.notesUsage).toMatchObject({ finalCalls: 1, translationCalls: 1, inputTokens: 1234, outputTokens: 567 });
  });
});

describe('NotesCoordinator: publish ordering (§12.2)', () => {
  it('a variant is never reported ready before its files are written: persist -> notes.ready -> notes.status', async () => {
    const h = await endedMeeting({ notesLanguages: ['tr'] });
    const events: string[] = [];
    const seenAtWrite: string[] = [];
    const writeNotes = h.store.writeNotes.bind(h.store);
    h.store.writeNotes = async (...args: Parameters<typeof h.store.writeNotes>) => {
      // Public state while the write is in flight: the new variant must not look ready yet.
      seenAtWrite.push(statuses(h).join(','));
      const ok = await writeNotes(...args);
      events.push('persisted');
      return ok;
    };
    const original = h.sink.send.bind(h.sink);
    h.sink.send = (m) => {
      if (m.type === 'notes.ready' || m.type === 'notes.status') events.push(m.type);
      original(m);
    };
    await h.session.end('user');
    await h.session.settled();
    expect(seenAtWrite.length).toBeGreaterThan(0);
    expect(seenAtWrite.every((x) => x !== 'tr:ready')).toBe(true);
    expect(events.indexOf('persisted')).toBeGreaterThanOrEqual(0);
    expect(events.indexOf('persisted')).toBeLessThan(events.indexOf('notes.ready'));
    expect(events.indexOf('notes.ready')).toBeLessThan(events.indexOf('notes.status'));
    expect(statuses(h)).toEqual(['tr:ready']);
    expect(h.session.view().finalNotes).toHaveLength(1);
    expect(existsSync(join(dirOf(h), 'notes.json'))).toBe(true);
  });

  it('a regenerate during a pending commit makes that commit stale: no ready status, no stale notes.ready', async () => {
    const gen = new FakeNotesGenerator();
    const h = await endedMeeting({ notesLanguages: ['tr'], notes: gen });
    // Hold the persist of the first (soon stale) commit.
    const persistGate = deferred<void>();
    const writeNotes = h.store.writeNotes.bind(h.store);
    let writes = 0;
    h.store.writeNotes = async (...args: Parameters<typeof h.store.writeNotes>) => {
      writes++;
      if (writes === 1) await persistGate.promise;
      return writeNotes(...args);
    };
    await h.session.end('user');
    await vi.waitFor(() => expect(writes).toBe(1)); // the primary is ready and its commit awaits the disk
    // The regenerate's own generation stays pending, so nothing fresh can be published meanwhile.
    const regenGate = deferred<MeetingNotes>();
    gen.impl = () => regenGate.promise;
    const before = h.sink.messages.length;
    expect(h.session.regenerateNotes()).toBe('started');
    persistGate.resolve();
    await tick(20);
    expect(statuses(h)).toEqual(['tr:pending']);
    const after = h.sink.messages.slice(before);
    expect(after.some((m) => m.type === 'notes.ready')).toBe(false);
    expect(after.filter((m) => m.type === 'notes.status').every((m) => m.type === 'notes.status' && m.notes.variants.every((v) => v.status !== 'ready'))).toBe(true);
    // Finishing the regenerate publishes normally.
    regenGate.resolve(fakeNotes({ sessionId: h.session.id, language: 'tr' }));
    await h.session.settled();
    expect(statuses(h)).toEqual(['tr:ready']);
    expect(h.sink.ofType('notes.ready').length).toBeGreaterThan(0);
  });

  it('a live draft accepted after the primary FAILED rewrites notes.md and is announced after the write', async () => {
    const gen = new FakeNotesGenerator();
    gen.impl = async () => {
      throw err('NOTES_REFUSED', false);
    };
    const h = await endedMeeting({ notes: gen, notesLanguages: ['tr'] });
    await h.session.end('user');
    await h.session.settled();
    expect(h.session.notes.info().variants[0]!.status).toBe('failed');
    expect(existsSync(join(dirOf(h), 'notes.md')) ? readFileSync(join(dirOf(h), 'notes.md'), 'utf8') : '').not.toContain('Late draft');

    const events: string[] = [];
    const writeNotes = h.store.writeNotes.bind(h.store);
    h.store.writeNotes = async (...args: Parameters<typeof h.store.writeNotes>) => {
      const ok = await writeNotes(...args);
      events.push('persisted');
      return ok;
    };
    const original = h.sink.send.bind(h.sink);
    h.sink.send = (m) => {
      if (m.type === 'notes.live') events.push('notes.live');
      original(m);
    };
    const draft = fakeNotes({ sessionId: h.session.id, language: 'tr', kind: 'live', title: 'Late draft' });
    expect(h.session.notes.acceptLive(draft)).toBe(true);
    await h.session.notes.persistLive();
    expect(events).toEqual(['persisted', 'notes.live']);
    expect(readFileSync(join(dirOf(h), 'notes.md'), 'utf8')).toContain('# Late draft');
    expect(JSON.parse(readFileSync(join(dirOf(h), 'notes.json'), 'utf8')).live.title).toBe('Late draft');
  });
});
