import { existsSync, mkdirSync, readFileSync, readdirSync, rmdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../src/log';
import { FileSessionStore, isValidSessionId } from '../src/storage/session-store';
import { BACKENDS, openBackend } from './helpers/store-backends';
import { SAMPLE_ID, SAMPLE_SEGMENTS, sampleView } from './helpers/sample';
import { makeTmpDir } from './helpers/tmp';

const dirOf = (root: string) => join(root, 'sessions', SAMPLE_ID);

describe.each(BACKENDS)('SessionStore (%s)', (backend) => {
  it('rebuilds a session from disk: translation events fold into segments', async () => {
    const h = openBackend(backend);
    const writer = h.store;
    const view = sampleView({ state: 'ended' });
    await writer.init(view);
    const [a, b] = view.segments;
    await writer.appendSegment(SAMPLE_ID, { ...a!, translation: { status: 'pending', language: 'en', text: null } });
    await writer.appendSegment(SAMPLE_ID, { ...b!, translation: { status: 'pending', language: 'tr', text: null } });
    await writer.appendTranslation(SAMPLE_ID, a!.id, { status: 'done', language: 'en', text: 'Hello, good morning everyone.' });
    await writer.appendTranslation(SAMPLE_ID, b!.id, {
      status: 'failed',
      language: 'tr',
      text: null,
      error: { code: 'TRANSLATION_TIMEOUT', message: 'x', retryable: true },
    });

    const loaded = await h.reopen().load(SAMPLE_ID); // "after a restart"
    expect(loaded).not.toBeNull();
    expect(loaded!.state).toBe('ended');
    expect(loaded!.segments.map((s) => s.id)).toEqual(['seg-000001', 'seg-000002']);
    expect(loaded!.segments[0]!.translation).toEqual({ status: 'done', language: 'en', text: 'Hello, good morning everyone.' });
    expect(loaded!.segments[1]!.translation).toMatchObject({ status: 'failed', error: { code: 'TRANSLATION_TIMEOUT' } });
    expect(loaded!.durationMs).toBe(2_530_000);
  });

  it('a later translation event wins (retry after failure)', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView());
    await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!);
    await store.appendTranslation(SAMPLE_ID, 'seg-000001', { status: 'failed', language: 'en', text: null, error: { code: 'TRANSLATION_FAILED', message: 'x', retryable: true } });
    await store.appendTranslation(SAMPLE_ID, 'seg-000001', { status: 'done', language: 'en', text: 'Second try' });
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.segments[0]!.translation).toEqual({ status: 'done', language: 'en', text: 'Second try' });
  });

  it('interrupted sessions: active -> failed, pending translations -> failed', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ state: 'active', endedAt: null, durationMs: 1000 }));
    await store.appendSegment(SAMPLE_ID, { ...SAMPLE_SEGMENTS[0]!, translation: { status: 'pending', language: 'en', text: null } });
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.state).toBe('failed');
    expect(loaded!.endedAt).toBeNull();
    expect(loaded!.segments).toHaveLength(1);
    expect(loaded!.segments[0]!.translation).toMatchObject({ status: 'failed', error: { code: 'TRANSLATION_FAILED' } });
    expect(loaded!.durationMs).toBe(8000); // last segment end
  });

  it('rewriteSegments replaces the segments, clears dirty and turns pending translations into failed on load', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView());
    await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS);
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.segments.map((s) => s.id)).toEqual(SAMPLE_SEGMENTS.map((s) => s.id));
    expect(loaded!.segments.find((s) => s.id === 'seg-000005')!.translation!.status).toBe('failed'); // pending -> interrupted
    await store.rewriteSegments(SAMPLE_ID, [SAMPLE_SEGMENTS[0]!]);
    expect((await store.load(SAMPLE_ID))!.segments).toHaveLength(1);
  });

  it('load() returns null for unknown and invalid ids', async () => {
    const store = openBackend(backend).store;
    expect(await store.load('11111111-1111-4111-8111-111111111111')).toBeNull();
    expect(await store.load('../x')).toBeNull();
  });
});

describe('FileSessionStore', () => {
  it('validates session ids (no path traversal)', () => {
    expect(isValidSessionId(SAMPLE_ID)).toBe(true);
    for (const bad of ['', '..', '../x', 'a/b', 'short', 'x'.repeat(65), 'a b c d e f g h']) expect(isValidSessionId(bad)).toBe(false);
    const store = new FileSessionStore(makeTmpDir(), silentLogger);
    expect(() => store.sessionDir('../../etc')).toThrow();
  });

  it('writes session.json atomically (no temp files left) without the resume token', async () => {
    const root = makeTmpDir();
    const store = new FileSessionStore(root, silentLogger);
    expect(await store.init(sampleView({ state: 'active', endedAt: null }))).toBe(true);
    const files = readdirSync(dirOf(root));
    expect(files).toEqual(['session.json']);
    const record = JSON.parse(readFileSync(join(dirOf(root), 'session.json'), 'utf8'));
    expect(record).toMatchObject({ version: 2, sessionId: SAMPLE_ID, state: 'active', config: { sourceLanguage: 'tr' } });
    expect(JSON.stringify(record)).not.toMatch(/token/i);
  });

  it('appends one JSON line per event, in order, even when calls are not awaited', async () => {
    const root = makeTmpDir();
    const store = new FileSessionStore(root, silentLogger);
    const [s1, s2] = SAMPLE_SEGMENTS;
    void store.appendSegment(SAMPLE_ID, s1!);
    void store.appendTranslation(SAMPLE_ID, s1!.id, { status: 'done', language: 'en', text: 'Hello' });
    void store.appendSegment(SAMPLE_ID, s2!);
    await store.flush(SAMPLE_ID);
    const lines = readFileSync(join(dirOf(root), 'segments.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l));
    expect(lines.map((l) => [l.kind, l.id ?? l.segmentId])).toEqual([
      ['segment', 'seg-000001'],
      ['translation', 'seg-000001'],
      ['segment', 'seg-000002'],
    ]);
    expect(lines[1]).toMatchObject({ status: 'done', language: 'en', text: 'Hello' });
  });

  it('load() returns null for unknown / invalid ids and corrupt records', async () => {
    const root = makeTmpDir();
    const store = new FileSessionStore(root, silentLogger);
    expect(await store.load('11111111-1111-4111-8111-111111111111')).toBeNull();
    expect(await store.load('../x')).toBeNull();
    mkdirSync(dirOf(root), { recursive: true });
    writeFileSync(join(dirOf(root), 'session.json'), '{ not json');
    expect(await store.load(SAMPLE_ID)).toBeNull();
  });

  it('interrupted sessions: torn last line ignored', async () => {
    const root = makeTmpDir();
    const store = new FileSessionStore(root, silentLogger);
    await store.init(sampleView({ state: 'active', endedAt: null, durationMs: 1000 }));
    await store.appendSegment(SAMPLE_ID, { ...SAMPLE_SEGMENTS[0]!, translation: { status: 'pending', language: 'en', text: null } });
    writeFileSync(join(dirOf(root), 'segments.jsonl'), readFileSync(join(dirOf(root), 'segments.jsonl'), 'utf8') + '{"kind":"segment","id":"seg-0000');
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.state).toBe('failed');
    expect(loaded!.endedAt).toBeNull();
    expect(loaded!.segments).toHaveLength(1);
    expect(loaded!.segments[0]!.translation).toMatchObject({ status: 'failed', error: { code: 'TRANSLATION_FAILED' } });
    expect(loaded!.durationMs).toBe(8000); // last segment end
  });

  it('writeTranscripts and rewriteSegments produce complete files', async () => {
    const root = makeTmpDir();
    const store = new FileSessionStore(root, silentLogger);
    await store.writeTranscripts(SAMPLE_ID, '# md', 'txt');
    expect(readFileSync(join(dirOf(root), 'transcript.md'), 'utf8')).toBe('# md');
    expect(readFileSync(join(dirOf(root), 'transcript.txt'), 'utf8')).toBe('txt');
    await store.init(sampleView());
    await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS);
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.segments.map((s) => s.id)).toEqual(SAMPLE_SEGMENTS.filter((s) => s.id).map((s) => s.id));
    expect(loaded!.segments.find((s) => s.id === 'seg-000005')!.translation!.status).toBe('failed'); // pending -> interrupted
  });

  it('write failures resolve false, mark the store dirty and call the hook once per failure; rewrite repairs', async () => {
    const root = makeTmpDir();
    const onWriteError = vi.fn();
    const store = new FileSessionStore(root, silentLogger, { onWriteError });
    const segmentsPath = join(dirOf(root), 'segments.jsonl');
    // A directory where the file should be makes the write fail on every OS and for every user.
    mkdirSync(segmentsPath, { recursive: true });
    const ok = await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!);
    expect(ok).toBe(false);
    expect(store.isDirty(SAMPLE_ID)).toBe(true);
    expect(onWriteError).toHaveBeenCalledTimes(1);

    rmdirSync(segmentsPath);
    expect(await store.rewriteSegments(SAMPLE_ID, [SAMPLE_SEGMENTS[0]!])).toBe(true);
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
    expect(existsSync(segmentsPath)).toBe(true);
    expect(statSync(segmentsPath).isFile()).toBe(true);
  });
});
