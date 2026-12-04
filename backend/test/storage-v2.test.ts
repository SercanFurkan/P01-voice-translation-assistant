import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { silentLogger } from '../src/log';
import { convertLegacySession } from '../src/storage/legacy';
import { FileSessionStore } from '../src/storage/session-store';
import { BACKENDS, openBackend } from './helpers/store-backends';
import { READY_INFO, SAMPLE_ID, SAMPLE_LIVE, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';
import { makeTmpDir } from './helpers/tmp';

const FIXTURES = fileURLToPath(new URL('./fixtures/legacy-v1/', import.meta.url));
const LEGACY = (n: number): string => `aaaaaaaa-0000-4000-8000-00000000000${n}`;

/** Copy a legacy fixture folder into a fresh data dir; returns the store and the session folder. */
function legacyStore(n: number): { store: FileSessionStore; dir: string; root: string } {
  const root = makeTmpDir();
  mkdirSync(join(root, 'sessions'), { recursive: true });
  const dir = join(root, 'sessions', LEGACY(n));
  cpSync(join(FIXTURES, LEGACY(n)), dir, { recursive: true });
  return { store: new FileSessionStore(root, silentLogger), dir, root };
}

/** name -> content for every file in a folder. */
function snapshot(dir: string): Record<string, string> {
  return Object.fromEntries(readdirSync(dir).sort().map((f) => [f, readFileSync(join(dir, f), 'utf8')]));
}

describe.each(BACKENDS)('notes (%s)', (backend) => {
  it('round-trips live + final variants in variants order', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ notes: structuredClone(READY_INFO) }));
    // stored in a different order than the variants; the loader re-orders
    await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_EN, SAMPLE_NOTES_TR] }, '# notes');
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.finalNotes.map((n) => n.language)).toEqual(['tr', 'en']);
    expect(loaded!.liveNotes).toEqual(SAMPLE_LIVE);
    expect(loaded!.notes).toEqual(READY_INFO);
    expect(loaded!.config.notesLanguages).toEqual(['tr', 'en']);
  });

  it('a draft survives a crash: live notes load without any final notes', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ state: 'active', endedAt: null }));
    await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [] });
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.state).toBe('failed');
    expect(loaded!.liveNotes!.title).toBe('Canlı notlar');
    expect(loaded!.finalNotes).toEqual([]);
  });

  it('interrupted: pending variants become failed NOTES_FAILED (retryable); ready without data too', async () => {
    const store = openBackend(backend).store;
    await store.init(
      sampleView({
        notes: {
          variants: [
            { language: 'tr', origin: 'generated', status: 'ready', error: null },
            { language: 'en', origin: 'translated', status: 'pending', error: null },
          ],
        },
      }),
    );
    await store.writeNotes(SAMPLE_ID, { live: null, final: [SAMPLE_NOTES_TR] });
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.notes.variants[0]!.status).toBe('ready');
    expect(loaded!.notes.variants[1]).toMatchObject({ status: 'failed', error: { code: 'NOTES_FAILED', retryable: true } });
    expect(loaded!.finalNotes.map((n) => n.language)).toEqual(['tr']);

    // notes lost: a "ready" variant cannot be served
    const store2 = openBackend(backend).store;
    await store2.init(sampleView({ notes: structuredClone(READY_INFO) }));
    const loaded2 = await store2.load(SAMPLE_ID);
    expect(loaded2!.notes.variants.every((v) => v.status === 'failed')).toBe(true);
    expect(loaded2!.finalNotes).toEqual([]);
  });
});

describe('notes.json (v2, files)', () => {
  it('is written atomically (no temp files) with live + final variants', async () => {
    const root = makeTmpDir();
    const store = new FileSessionStore(root, silentLogger);
    const view = sampleView({ notes: structuredClone(READY_INFO) });
    await store.init(view);
    // stored in a different order than the variants; the loader re-orders
    await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [SAMPLE_NOTES_EN, SAMPLE_NOTES_TR] }, '# notes');
    const dir = join(root, 'sessions', SAMPLE_ID);
    expect(readdirSync(dir).filter((f) => f.endsWith('.tmp'))).toEqual([]);
    expect(JSON.parse(readFileSync(join(dir, 'notes.json'), 'utf8'))).toMatchObject({ version: 1, live: { kind: 'live' } });
    expect(readFileSync(join(dir, 'notes.md'), 'utf8')).toBe('# notes');

    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.finalNotes.map((n) => n.language)).toEqual(['tr', 'en']);
    expect(loaded!.liveNotes).toEqual(SAMPLE_LIVE);
    expect(loaded!.notes).toEqual(READY_INFO);
    expect(loaded!.config.notesLanguages).toEqual(['tr', 'en']);
  });

  it('null markdown leaves notes.md untouched (live draft updates)', async () => {
    const root = makeTmpDir();
    const store = new FileSessionStore(root, silentLogger);
    await store.writeNotes(SAMPLE_ID, { live: null, final: [] }, '# first');
    await store.writeNotes(SAMPLE_ID, { live: SAMPLE_LIVE, final: [] });
    expect(readFileSync(join(root, 'sessions', SAMPLE_ID, 'notes.md'), 'utf8')).toBe('# first');
  });

  it('record v2 has no summary fields and never the resume token', async () => {
    const root = makeTmpDir();
    const store = new FileSessionStore(root, silentLogger);
    await store.init(sampleView());
    const text = readFileSync(join(root, 'sessions', SAMPLE_ID, 'session.json'), 'utf8');
    const record = JSON.parse(text);
    expect(record.version).toBe(2);
    expect(record.notes.variants).toHaveLength(2);
    expect(text).not.toMatch(/summary|token/i);
  });

  it('rejects unknown record versions', async () => {
    const root = makeTmpDir();
    const dir = join(root, 'sessions', SAMPLE_ID);
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'session.json'), JSON.stringify({ version: 3, sessionId: SAMPLE_ID }));
    expect(await new FileSessionStore(root, silentLogger).load(SAMPLE_ID)).toBeNull();
  });
});

describe('legacy v1 folders (§12.7)', () => {
  it('summary ready: converted to one final generated variant, config mapped, nothing written', async () => {
    const { store, dir } = legacyStore(1);
    const before = snapshot(dir);
    const view = (await store.load(LEGACY(1)))!;
    expect(snapshot(dir)).toEqual(before); // read-only
    expect(view.config).toMatchObject({ notesLanguages: ['en'], liveNotes: false, sourceLanguage: 'tr' });
    expect(view.config).not.toHaveProperty('summaryLanguage');
    expect(view.notes).toEqual({ variants: [{ language: 'en', origin: 'generated', status: 'ready', error: null }] });
    expect(view.liveNotes).toBeNull();
    expect(view.finalNotes).toHaveLength(1);
    expect(view.finalNotes[0]).toEqual({
      sessionId: LEGACY(1),
      kind: 'final',
      language: 'en',
      origin: 'generated',
      translatedFrom: null,
      title: 'Release planning',
      overview: 'The team agreed to ship on Friday.',
      keyPoints: [
        { text: 'Tests are complete', sourceSegmentIds: [] },
        { text: 'No critical bugs', sourceSegmentIds: [] },
      ],
      decisions: [{ text: 'Ship version 2 on Friday', sourceSegmentIds: ['seg-000001'] }],
      actionItems: [
        { owner: 'Ahmet', task: 'Update the docs', due: 'Friday', sourceSegmentIds: [] },
        { owner: null, task: 'Send the notes', due: null, sourceSegmentIds: [] },
      ],
      openQuestions: [],
      coveredSegmentCount: 2,
      generatedAt: '2026-11-20T15:00:00.000Z',
      model: 'claude-opus-5-5',
    });
    expect(view.segments).toHaveLength(2);
  });

  it('failed summary: SUMMARY_TIMEOUT maps to NOTES_TIMEOUT, retryable kept', async () => {
    const { store, dir } = legacyStore(2);
    const before = snapshot(dir);
    const view = (await store.load(LEGACY(2)))!;
    expect(snapshot(dir)).toEqual(before);
    expect(view.notes.variants).toEqual([
      {
        language: 'en',
        origin: 'generated',
        status: 'failed',
        error: { code: 'NOTES_TIMEOUT', message: 'Summary generation timed out.', retryable: true },
      },
    ]);
    expect(view.finalNotes).toEqual([]);
  });

  it('pending summary (interrupted): failed NOTES_FAILED retryable', async () => {
    const { store } = legacyStore(3);
    const view = (await store.load(LEGACY(3)))!;
    expect(view.notes.variants[0]).toMatchObject({ status: 'failed', error: { code: 'NOTES_FAILED', retryable: true } });
  });

  it('corrupt summary.json (wrong shape or invalid JSON): notes failed NOTES_FAILED retryable', async () => {
    for (const body of ['{"title": 5}', '{not json', '[]', 'null']) {
      const { store, dir } = legacyStore(1);
      writeFileSync(join(dir, 'summary.json'), body);
      const view = (await store.load(LEGACY(1)))!;
      expect(view.notes.variants[0]).toMatchObject({ status: 'failed', error: { code: 'NOTES_FAILED', retryable: true } });
      expect(view.finalNotes).toEqual([]);
    }
  });

  it('corrupt session.json (missing config/notes, wrong type) loads as not found', async () => {
    for (const body of ['{"version":1,"sessionId":"%ID%"}', '{"version":2,"sessionId":"%ID%","config":{}}', '[]', 'null', '{oops']) {
      const { store, dir } = legacyStore(1);
      writeFileSync(join(dir, 'session.json'), body.replace('%ID%', LEGACY(1)));
      expect(await store.load(LEGACY(1))).toBeNull();
    }
  });

  it('not_started summary stays not_started', async () => {
    const { store } = legacyStore(4);
    expect((await store.load(LEGACY(4)))!.notes.variants[0]).toMatchObject({ status: 'not_started', error: null });
  });

  it('interrupted v1 session (state active): failed state, segments readable', async () => {
    const { store } = legacyStore(5);
    const view = (await store.load(LEGACY(5)))!;
    expect(view.state).toBe('failed');
    expect(view.segments).toHaveLength(2);
    expect(view.segments[0]!.translation).toMatchObject({ status: 'done', text: 'Hello, good morning everyone.' });
  });

  it('first notes write rewrites the folder as v2 and keeps summary.json byte-identical', async () => {
    const { store, dir } = legacyStore(1);
    const summaryBefore = readFileSync(join(dir, 'summary.json'), 'utf8');
    const view = (await store.load(LEGACY(1)))!;
    await store.writeRecord(view);
    await store.writeNotes(LEGACY(1), { live: view.liveNotes, final: view.finalNotes }, '# notes');
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toMatchObject({
      version: 2,
      config: { notesLanguages: ['en'], liveNotes: false },
      notes: { variants: [{ language: 'en', status: 'ready' }] },
    });
    expect(readFileSync(join(dir, 'session.json'), 'utf8')).not.toContain('summaryStatus');
    expect(existsSync(join(dir, 'notes.json'))).toBe(true);
    expect(readFileSync(join(dir, 'summary.json'), 'utf8')).toBe(summaryBefore);
    expect(existsSync(join(dir, 'summary.md'))).toBe(true);
    // and it loads again as v2 with the same notes
    const again = (await store.load(LEGACY(1)))!;
    expect(again.finalNotes).toEqual(view.finalNotes);
  });

  it('convertLegacySession is pure and handles a missing summaryLanguage (falls back to target)', () => {
    const config = { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'], translatePartials: false } as const;
    const input = { config: { ...config, audioSources: ['mic' as const] }, summaryStatus: 'not_started' as const, summaryError: null };
    const out = convertLegacySession(input, null, 0);
    expect(out.config.notesLanguages).toEqual(['en']);
    expect(input.config).not.toHaveProperty('notesLanguages');
  });
});
