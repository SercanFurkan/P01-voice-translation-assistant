import { existsSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { MeetingNotes, NotesRequest } from '@p01/shared';
import { deferred, err, openHarness, tick } from './helpers/fakes';
import { FakeNotesGenerator, fakeNotes } from './helpers/fake-services';

/** A notes generator whose calls stay pending until the test settles them. */
function scriptedNotes() {
  const calls: Array<{ req: NotesRequest; signal?: AbortSignal; result: ReturnType<typeof deferred<MeetingNotes>> }> = [];
  const notes = new FakeNotesGenerator();
  notes.impl = (req, options) => {
    const result = deferred<MeetingNotes>();
    calls.push({ req, ...(options?.signal ? { signal: options.signal } : {}), result });
    return result.promise;
  };
  return { notes, calls };
}

const dirOf = (h: Awaited<ReturnType<typeof openHarness>>) => join(h.deps.config.dataDir, 'sessions', h.session.id);

describe('end flow: drain order', () => {
  it('waits for an active detach drain before persisting a trailing final', async () => {
    const h = await openHarness({ config: { bidirectional: false } });
    const stream = h.stt.current;
    const finish = deferred<void>();
    const end = stream.end.bind(stream);
    stream.onEndEmit = () => stream.final('Trailing final.', 'en', 0, 100);
    const endStream = vi.spyOn(stream, 'end').mockImplementation(async () => {
      await finish.promise;
      await end();
    });
    h.session.detach();
    h.session.attach(h.sink);
    const ending = h.session.end('server_shutdown');
    try {
      await tick();
      expect(h.sink.ofType('session.ended')).toHaveLength(0);
    } finally {
      finish.resolve();
      await ending;
    }
    expect(endStream).toHaveBeenCalledTimes(1);
    expect(h.stt.streams).toHaveLength(1);
    expect(h.sink.ofType('session.ended')[0]).toMatchObject({ segmentCount: 1 });
    expect((await h.store.load(h.session.id))?.segments.map((segment) => segment.text)).toEqual(['Trailing final.']);
  });

  it('flushes trailing STT finals, waits for translations, then sends session.ended (and only then the final notes)', async () => {
    const { notes, calls } = scriptedNotes();
    const h = await openHarness({ notes });
    h.stt.current.final('Birinci.', 'tr', 0, 1000);
    h.stt.current.onEndEmit = () => h.stt.current.final('Son cümle.', 'tr', 1000, 2000); // arrives during end()
    await tick();

    const ending = h.session.end('user');
    await tick(10);
    expect(h.sink.ofType('session.ended')).toHaveLength(0); // still draining translations
    h.translator.calls[0]!.succeed();
    await tick(10);
    h.translator.calls[1]!.succeed();
    await ending;

    const types = h.sink.types;
    expect(h.sink.ofType('status')[0]!.state).toBe('ending');
    expect(types.indexOf('status')).toBeLessThan(types.lastIndexOf('transcript.final')); // ending announced first
    const iEnded = types.indexOf('session.ended');
    expect(types.lastIndexOf('transcript.final')).toBeLessThan(iEnded);
    expect(types.lastIndexOf('translation.final')).toBeLessThan(iEnded);
    expect(h.stt.current.ended).toBe(true);

    const ended = h.sink.ofType('session.ended')[0]!;
    expect(ended).toMatchObject({ sessionId: h.session.id, reason: 'user', segmentCount: 2 });
    expect(ended.notes.variants.map((v) => [v.language, v.status])).toEqual([['tr', 'pending']]);
    expect(ended.downloads.markdown).toBe(`/api/sessions/${h.session.id}/transcript?format=md`);
    expect(ended.downloads.notes).toBe(`/api/sessions/${h.session.id}/notes?format=md`);
    expect(h.session.state).toBe('ended');
    expect(calls).toHaveLength(1); // notes started after ended
    expect(h.sink.ofType('notes.ready')).toHaveLength(0);

    calls[0]!.result.resolve(fakeNotes({ sessionId: h.session.id, language: 'tr' }));
    await h.session.settled();
    expect(h.sink.types.indexOf('notes.ready')).toBeGreaterThan(iEnded);
  });

  it('translations still pending after the drain timeout become TRANSLATION_TIMEOUT before session.ended', async () => {
    const h = await openHarness({ timeouts: { translationDrainMs: 40 } });
    h.stt.current.final('Takılan.', 'tr');
    h.stt.current.final('Bitti.', 'tr');
    await tick();
    h.translator.calls[1]!.succeed();
    await h.session.end('user');

    const failed = h.sink.ofType('translation.failed');
    expect(failed).toHaveLength(1);
    expect(failed[0]).toMatchObject({ segmentId: 'seg-000001', error: { code: 'TRANSLATION_TIMEOUT', retryable: true } });
    expect(h.sink.types.indexOf('translation.failed')).toBeLessThan(h.sink.types.indexOf('session.ended'));
    expect(h.session.segments[0]!.translation).toMatchObject({ status: 'failed' });
    expect(h.session.pendingTranslations).toBe(0);
    // A late result must not resurrect the segment.
    h.translator.calls[0]!.succeed('too late');
    await tick();
    expect(h.sink.ofType('translation.final').map((m) => m.segmentId)).toEqual(['seg-000002']);
  });

  it('aborts an STT stream that does not finish ending in time', async () => {
    const h = await openHarness({ timeouts: { sttEndMs: 30 } });
    h.stt.current.end = () => new Promise(() => {}); // hangs forever
    await h.session.end('user');
    expect(h.stt.current.aborted).toBe(true);
    expect(h.session.state).toBe('ended');
  });

  it('is idempotent: a second end() does not send a second session.ended', async () => {
    const h = await openHarness();
    const a = h.session.end('user');
    const b = h.session.end('max_duration');
    expect(b).toBe(a);
    await a;
    await h.session.end('user');
    expect(h.sink.ofType('session.ended')).toHaveLength(1);
    expect(h.sink.ofType('session.ended')[0]!.reason).toBe('user');
  });

  it('drops audio and rejects retries once ending', async () => {
    const h = await openHarness();
    h.stt.current.final('Bir.', 'tr');
    await tick();
    h.translator.calls[0]!.fail(err('TRANSLATION_FAILED', true));
    await tick();
    const ending = h.session.end('user');
    h.session.writeAudio(new Uint8Array(3200));
    expect(h.stt.current.written).toHaveLength(0);
    await ending;
    expect(h.session.retryTranslation('seg-000001')).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
  });

  it('works without a connected client (auto end) and still persists', async () => {
    const h = await openHarness();
    h.stt.current.final('Offline.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed();
    h.session.detach();
    h.sink.clear();
    await h.session.end('resume_timeout');
    expect(h.sink.messages).toEqual([]);
    await h.session.settled();
    expect(existsSync(join(dirOf(h), 'transcript.md'))).toBe(true);
  });
});

describe('end flow: persistence', () => {
  it('repairs a pending segment append that fails during the end flow', async () => {
    const h = await openHarness({ config: { bidirectional: false } });
    await h.store.flush(h.session.id);
    const segmentsPath = join(dirOf(h), 'segments.jsonl');
    mkdirSync(segmentsPath); // The append fails while this path is a directory.
    const appendSegment = h.store.appendSegment.bind(h.store);
    const append = vi.spyOn(h.store, 'appendSegment').mockImplementationOnce(async (id, segment) => {
      const written = await appendSegment(id, segment);
      rmdirSync(segmentsPath);
      return written;
    });
    h.stt.current.onEndEmit = () => h.stt.current.final('Preserved final.', 'en', 0, 100);

    await h.session.end('server_shutdown');

    await expect(append.mock.results[0]?.value).resolves.toBe(false);
    expect(h.store.isDirty(h.session.id)).toBe(false);
    expect((await h.store.load(h.session.id))?.segments.map((segment) => segment.text)).toEqual(['Preserved final.']);
  });

  it('has transcript.md/.txt and session.json on disk when session.ended is sent', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 2000);
    await tick();
    h.translator.calls[0]!.succeed('Hello world.');
    await h.session.end('user');
    const dir = dirOf(h);
    const md = readFileSync(join(dir, 'transcript.md'), 'utf8');
    expect(md).toContain('Merhaba dünya.');
    expect(md).toContain('> **(en)** Hello world.');
    expect(readFileSync(join(dir, 'transcript.txt'), 'utf8')).toContain('(en) Hello world.');
    const record = JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'));
    expect(record).toMatchObject({ state: 'ended', endReason: 'user', segmentCount: 1, notes: { variants: [{ language: 'tr', status: 'pending' }] } });
    await h.session.settled();
  });

  it('writes notes.json/notes.md and rewrites transcript.md with the notes section when they are ready', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed('Hello.');
    await h.session.end('user');
    await h.session.settled();

    const ready = h.sink.ofType('notes.ready')[0]!;
    expect(ready.notes).toMatchObject({ sessionId: h.session.id, kind: 'final', language: 'tr' });
    const dir = dirOf(h);
    expect(JSON.parse(readFileSync(join(dir, 'notes.json'), 'utf8')).final[0].title).toBe('Fake');
    expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toContain('# Fake');
    expect(readFileSync(join(dir, 'transcript.md'), 'utf8')).toContain('## Toplantı notları — Fake (Türkçe)');
    expect(readFileSync(join(dir, 'transcript.txt'), 'utf8')).toContain('NOTES (Türkçe): Fake');
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toMatchObject({
      version: 2,
      notes: { variants: [{ status: 'ready' }] },
      endReason: 'user',
    });
    expect(existsSync(join(dir, 'summary.json'))).toBe(false); // v2 code never writes legacy files
  });

  it('server_shutdown ends without calling the notes generator (not_started); POST can start it later', async () => {
    const { notes, calls } = scriptedNotes();
    const h = await openHarness({ notes });
    h.stt.current.final('Bir.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed();
    await h.session.end('server_shutdown');
    await h.session.settled();
    expect(calls).toHaveLength(0);
    const ended = h.sink.ofType('session.ended')[0]!;
    expect(ended).toMatchObject({ reason: 'server_shutdown' });
    expect(ended.notes.variants[0]).toMatchObject({ status: 'not_started', error: null });
    expect(h.session.regenerateNotes()).toBe('started');
    await tick();
    expect(calls).toHaveLength(1);
    calls[0]!.result.resolve(fakeNotes({ sessionId: h.session.id, language: 'tr' }));
    await h.session.settled();
  });

  it('a storage failure is reported once as a non-fatal STORAGE_FAILED warning', async () => {
    const h = await openHarness();
    h.session.notifyStorageFailure();
    h.session.notifyStorageFailure();
    expect(h.sink.ofType('error')).toEqual([
      expect.objectContaining({ fatal: false, error: expect.objectContaining({ code: 'STORAGE_FAILED' }) }),
    ]);
  });
});

describe('final notes: end flow', () => {
  it('empty meeting: session.ended already carries primary failed TRANSCRIPT_EMPTY (not retryable); no calls; transcript still written', async () => {
    const { notes, calls } = scriptedNotes();
    const h = await openHarness({ notes, notesLanguages: ['tr', 'en'] });
    await h.session.end('user');
    await h.session.settled();
    expect(calls).toHaveLength(0);
    const ended = h.sink.ofType('session.ended')[0]!;
    expect(ended.notes.variants).toEqual([
      { language: 'tr', origin: 'generated', status: 'failed', error: expect.objectContaining({ code: 'TRANSCRIPT_EMPTY', retryable: false }) },
      { language: 'en', origin: 'translated', status: 'not_started', error: null },
    ]);
    expect(h.sink.ofType('notes.ready')).toHaveLength(0);
    expect(readFileSync(join(dirOf(h), 'transcript.md'), 'utf8')).toContain('_No speech was transcribed._');
    expect(JSON.parse(readFileSync(join(dirOf(h), 'session.json'), 'utf8')).notes.variants[0].status).toBe('failed');
  });

  it('passes all segments, the primary language and times to the generator', async () => {
    const { notes, calls } = scriptedNotes();
    const h = await openHarness({ notes });
    h.stt.current.final('Bir.', 'tr');
    h.stt.current.final('İki.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed('One.');
    h.translator.calls[1]!.fail(err('TRANSLATION_FAILED', true));
    await h.session.end('user');
    await tick();
    const req = calls[0]!.req;
    expect(req).toMatchObject({ sessionId: h.session.id, language: 'tr', config: { sourceLanguage: 'tr', notesLanguages: ['tr'] } });
    expect(req.segments.map((s) => [s.id, s.translation!.status])).toEqual([
      ['seg-000001', 'done'],
      ['seg-000002', 'failed'],
    ]);
    expect(Date.parse(req.endedAt)).toBeGreaterThanOrEqual(Date.parse(req.startedAt));
    calls[0]!.result.resolve(fakeNotes({ sessionId: h.session.id, language: 'tr' }));
    await h.session.settled();
  });

  it('dispose() aborts a running notes call and drops its result (no notes.ready afterwards)', async () => {
    const { notes, calls } = scriptedNotes();
    const h = await openHarness({ notes });
    h.stt.current.final('Bir.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed();
    await h.session.end('user');
    await tick();
    h.session.dispose();
    await h.session.settled();
    expect(calls[0]!.signal!.aborted).toBe(true);
    expect(h.sink.ofType('notes.ready')).toHaveLength(0);
  });
});
