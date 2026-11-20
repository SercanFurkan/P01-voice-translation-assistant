import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { silentLogger } from '../src/log';
import { SessionStore, isValidSessionId } from '../src/storage/session-store';
import { SAMPLE_ID, SAMPLE_SEGMENTS, SAMPLE_SUMMARY, sampleView } from './helpers/sample';
import { makeTmpDir } from './helpers/tmp';

const dirOf = (root: string) => join(root, 'sessions', SAMPLE_ID);

describe('SessionStore', () => {
  it('validates session ids (no path traversal)', () => {
    expect(isValidSessionId(SAMPLE_ID)).toBe(true);
    for (const bad of ['', '..', '../x', 'a/b', 'short', 'x'.repeat(65), 'a b c d e f g h']) expect(isValidSessionId(bad)).toBe(false);
    const store = new SessionStore(makeTmpDir(), silentLogger);
    expect(() => store.sessionDir('../../etc')).toThrow();
  });

  it('writes session.json atomically (no temp files left) without the resume token', async () => {
    const root = makeTmpDir();
    const store = new SessionStore(root, silentLogger);
    expect(await store.init(sampleView({ state: 'active', endedAt: null }))).toBe(true);
    const files = readdirSync(dirOf(root));
    expect(files).toEqual(['session.json']);
    const record = JSON.parse(readFileSync(join(dirOf(root), 'session.json'), 'utf8'));
    expect(record).toMatchObject({ version: 1, sessionId: SAMPLE_ID, state: 'active', config: { sourceLanguage: 'tr' } });
    expect(JSON.stringify(record)).not.toMatch(/token/i);
  });

  it('appends one JSON line per event, in order, even when calls are not awaited', async () => {
    const root = makeTmpDir();
    const store = new SessionStore(root, silentLogger);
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
    const store = new SessionStore(root, silentLogger);
    expect(await store.load('11111111-1111-4111-8111-111111111111')).toBeNull();
    expect(await store.load('../x')).toBeNull();
    mkdirSync(dirOf(root), { recursive: true });
    writeFileSync(join(dirOf(root), 'session.json'), '{ not json');
    expect(await store.load(SAMPLE_ID)).toBeNull();
  });

  it('rebuilds a session from disk: translation events fold into segments', async () => {
    const root = makeTmpDir();
    const writer = new SessionStore(root, silentLogger);
    const view = sampleView({ state: 'ended', summaryStatus: 'not_started' });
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

    const loaded = await new SessionStore(root, silentLogger).load(SAMPLE_ID); // "after a restart"
    expect(loaded).not.toBeNull();
    expect(loaded!.state).toBe('ended');
    expect(loaded!.segments.map((s) => s.id)).toEqual(['seg-000001', 'seg-000002']);
    expect(loaded!.segments[0]!.translation).toEqual({ status: 'done', language: 'en', text: 'Hello, good morning everyone.' });
    expect(loaded!.segments[1]!.translation).toMatchObject({ status: 'failed', error: { code: 'TRANSLATION_TIMEOUT' } });
    expect(loaded!.durationMs).toBe(2_530_000);
  });

  it('a later translation event wins (retry after failure)', async () => {
    const root = makeTmpDir();
    const store = new SessionStore(root, silentLogger);
    await store.init(sampleView());
    await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!);
    await store.appendTranslation(SAMPLE_ID, 'seg-000001', { status: 'failed', language: 'en', text: null, error: { code: 'TRANSLATION_FAILED', message: 'x', retryable: true } });
    await store.appendTranslation(SAMPLE_ID, 'seg-000001', { status: 'done', language: 'en', text: 'Second try' });
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.segments[0]!.translation).toEqual({ status: 'done', language: 'en', text: 'Second try' });
  });

  it('interrupted sessions: active -> failed, pending translations -> failed, torn last line ignored', async () => {
    const root = makeTmpDir();
    const store = new SessionStore(root, silentLogger);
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

  it('summary.json marks the summary ready; a pending summary after a crash is reported failed/retryable', async () => {
    const root = makeTmpDir();
    const store = new SessionStore(root, silentLogger);
    await store.init(sampleView({ summaryStatus: 'pending' }));
    expect((await store.load(SAMPLE_ID))!.summaryStatus).toBe('failed');
    expect((await store.load(SAMPLE_ID))!.summaryError).toMatchObject({ retryable: true });
    await store.writeSummary(SAMPLE_ID, SAMPLE_SUMMARY, '# md');
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded).toMatchObject({ summaryStatus: 'ready', summaryError: null });
    expect(loaded!.summary!.title).toBe('Release planning');
    expect(readFileSync(join(dirOf(root), 'summary.md'), 'utf8')).toBe('# md');
  });

  it('writeTranscripts and rewriteSegments produce complete files', async () => {
    const root = makeTmpDir();
    const store = new SessionStore(root, silentLogger);
    await store.writeTranscripts(SAMPLE_ID, '# md', 'txt');
    expect(readFileSync(join(dirOf(root), 'transcript.md'), 'utf8')).toBe('# md');
    expect(readFileSync(join(dirOf(root), 'transcript.txt'), 'utf8')).toBe('txt');
    await store.init(sampleView());
    await store.rewriteSegments(SAMPLE_ID, SAMPLE_SEGMENTS);
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.segments.map((s) => s.id)).toEqual(SAMPLE_SEGMENTS.filter((s) => s.id).map((s) => s.id));
    expect(loaded!.segments.find((s) => s.id === 'seg-000005')!.translation!.status).toBe('failed'); // pending -> interrupted
  });

  it.skipIf(process.getuid?.() === 0)('write failures resolve false, mark the store dirty and call the hook once per failure; rewrite repairs', async () => {
    const root = makeTmpDir();
    const onWriteError = vi.fn();
    const store = new SessionStore(root, silentLogger, { onWriteError });
    mkdirSync(dirOf(root), { recursive: true });
    chmodSync(dirOf(root), 0o500); // read-only directory
    const ok = await store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!);
    expect(ok).toBe(false);
    expect(store.isDirty(SAMPLE_ID)).toBe(true);
    expect(onWriteError).toHaveBeenCalledTimes(1);

    chmodSync(dirOf(root), 0o700);
    expect(await store.rewriteSegments(SAMPLE_ID, [SAMPLE_SEGMENTS[0]!])).toBe(true);
    expect(store.isDirty(SAMPLE_ID)).toBe(false);
    expect(existsSync(join(dirOf(root), 'segments.jsonl'))).toBe(true);
  });
});
