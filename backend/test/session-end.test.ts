import { existsSync, mkdirSync, readFileSync, rmdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { MeetingSummary, Summarizer, SummaryRequest } from '@p01/shared';
import { generateSummary } from '../src/session/summary-call';
import { deferred, err, openHarness, tick } from './helpers/fakes';

function summaryFor(req: SummaryRequest): MeetingSummary {
  return {
    sessionId: req.sessionId,
    language: req.language,
    title: 'T',
    overview: 'O',
    keyPoints: [],
    decisions: [{ text: 'D', sourceSegmentIds: [] }],
    actionItems: [{ owner: 'A', task: 'Do it', due: null, sourceSegmentIds: [] }],
    generatedAt: new Date().toISOString(),
    model: 'fake',
  };
}

function scriptedSummarizer() {
  const calls: Array<{ req: SummaryRequest; signal?: AbortSignal; result: ReturnType<typeof deferred<MeetingSummary>> }> = [];
  const summarizer: Summarizer = {
    model: 'scripted',
    summarize(req, options) {
      const result = deferred<MeetingSummary>();
      calls.push({ req, ...(options?.signal ? { signal: options.signal } : {}), result });
      return result.promise;
    },
  };
  return { summarizer, calls };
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

  it('flushes trailing STT finals, waits for translations, then sends session.ended (and only then the summary)', async () => {
    const { summarizer, calls } = scriptedSummarizer();
    const h = await openHarness({ summarizer });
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
    expect(ended).toMatchObject({ sessionId: h.session.id, reason: 'user', segmentCount: 2, summaryStatus: 'pending' });
    expect(ended.downloads.markdown).toBe(`/api/sessions/${h.session.id}/transcript?format=md`);
    expect(h.session.state).toBe('ended');
    expect(calls).toHaveLength(1); // summary started after ended
    expect(h.sink.ofType('summary.ready')).toHaveLength(0);

    calls[0]!.result.resolve(summaryFor(calls[0]!.req));
    await h.session.settled();
    expect(h.sink.types.indexOf('summary.ready')).toBeGreaterThan(iEnded);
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
    expect(record).toMatchObject({ state: 'ended', endReason: 'user', segmentCount: 1, summaryStatus: 'pending' });
    await h.session.settled();
  });

  it('writes summary.json/.md and rewrites transcript.md with the summary section when it is ready', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed('Hello.');
    await h.session.end('user');
    await h.session.settled();

    const ready = h.sink.ofType('summary.ready')[0]!;
    expect(ready.summary.sessionId).toBe(h.session.id);
    const dir = dirOf(h);
    expect(JSON.parse(readFileSync(join(dir, 'summary.json'), 'utf8')).title).toBe('Fake');
    expect(readFileSync(join(dir, 'summary.md'), 'utf8')).toContain('# Fake');
    expect(readFileSync(join(dir, 'transcript.md'), 'utf8')).toContain('## Summary');
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8'))).toMatchObject({ summaryStatus: 'ready', endReason: 'user' });
    expect(h.session.summaryStatus).toBe('ready');
  });

  it('server_shutdown ends without calling the summarizer (summaryStatus not_started)', async () => {
    const { summarizer, calls } = scriptedSummarizer();
    const h = await openHarness({ summarizer });
    h.stt.current.final('Bir.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed();
    await h.session.end('server_shutdown');
    await h.session.settled();
    expect(calls).toHaveLength(0);
    expect(h.sink.ofType('session.ended')[0]).toMatchObject({ reason: 'server_shutdown', summaryStatus: 'not_started' });
    expect(h.session.startSummary()).toBe('started'); // can still be requested later
    await tick();
    expect(calls).toHaveLength(1);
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

describe('summary', () => {
  it('empty meeting -> summary.failed TRANSCRIPT_EMPTY (not retryable), summarizer not called', async () => {
    const { summarizer, calls } = scriptedSummarizer();
    const h = await openHarness({ summarizer });
    await h.session.end('user');
    await h.session.settled();
    expect(calls).toHaveLength(0);
    expect(h.sink.ofType('summary.failed')[0]).toMatchObject({ error: { code: 'TRANSCRIPT_EMPTY', retryable: false } });
    expect(h.session.summaryStatus).toBe('failed');
    // transcript is still written
    expect(readFileSync(join(dirOf(h), 'transcript.md'), 'utf8')).toContain('_No speech was transcribed._');
    expect(JSON.parse(readFileSync(join(dirOf(h), 'session.json'), 'utf8')).summaryStatus).toBe('failed');
  });

  it('summarizer failure -> summary.failed with the provider error; transcript files exist; retry works', async () => {
    const { summarizer, calls } = scriptedSummarizer();
    const h = await openHarness({ summarizer });
    h.stt.current.final('Bir.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed();
    await h.session.end('user');
    await tick();
    calls[0]!.result.reject(err('SUMMARY_TIMEOUT', true));
    await h.session.settled();
    expect(h.sink.ofType('summary.failed')[0]).toMatchObject({ error: { code: 'SUMMARY_TIMEOUT', retryable: true } });
    expect(existsSync(join(dirOf(h), 'transcript.md'))).toBe(true);
    expect(h.session.summaryError).toMatchObject({ code: 'SUMMARY_TIMEOUT' });

    expect(h.session.startSummary()).toBe('started');
    expect(h.session.summaryStatus).toBe('pending');
    expect(h.session.startSummary()).toBe('already_pending');
    await tick();
    calls[1]!.result.resolve(summaryFor(calls[1]!.req));
    await h.session.settled();
    expect(h.sink.ofType('summary.ready')).toHaveLength(1);
    expect(h.session.summaryStatus).toBe('ready');
    expect(h.session.summaryError).toBeNull();
  });

  it('startSummary is invalid while the session is running', async () => {
    const h = await openHarness();
    expect(h.session.startSummary()).toBe('invalid_state');
  });

  it('passes all segments, summaryLanguage and times to the summarizer', async () => {
    const { summarizer, calls } = scriptedSummarizer();
    const h = await openHarness({ summarizer });
    h.stt.current.final('Bir.', 'tr');
    h.stt.current.final('İki.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed('One.');
    h.translator.calls[1]!.fail(err('TRANSLATION_FAILED', true));
    await h.session.end('user');
    await tick();
    const req = calls[0]!.req;
    expect(req).toMatchObject({ sessionId: h.session.id, language: 'en', config: { sourceLanguage: 'tr' } });
    expect(req.segments.map((s) => [s.id, s.translation!.status])).toEqual([
      ['seg-000001', 'done'],
      ['seg-000002', 'failed'],
    ]);
    expect(Date.parse(req.endedAt)).toBeGreaterThanOrEqual(Date.parse(req.startedAt));
    calls[0]!.result.resolve(summaryFor(req));
    await h.session.settled();
  });

  it('dispose() cancels a running summary and reports it as retryable failure', async () => {
    const { summarizer, calls } = scriptedSummarizer();
    const h = await openHarness({ summarizer });
    h.stt.current.final('Bir.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed();
    await h.session.end('user');
    await tick();
    h.session.dispose();
    await h.session.settled();
    expect(calls[0]!.signal!.aborted).toBe(true);
    expect(h.sink.ofType('summary.failed')[0]).toMatchObject({ error: { retryable: true } });
  });
});

describe('generateSummary', () => {
  const view = {
    sessionId: 's',
    startedAt: '2026-01-01T00:00:00.000Z',
    endedAt: '2026-01-01T00:10:00.000Z',
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, summaryLanguage: 'tr', audioSources: ['mic'], translatePartials: false },
    segments: [{ id: 'seg-000001', index: 0, text: 'x', language: 'tr', startMs: 0, endMs: 1, source: 'mic', translation: null, finalizedAt: '' }],
  } as const;

  it('times out with SUMMARY_TIMEOUT even if the summarizer ignores the signal', async () => {
    const hang: Summarizer = { model: 'h', summarize: () => new Promise(() => {}) };
    const out = await generateSummary(hang, view as never, 30);
    expect(out).toEqual({ ok: false, error: expect.objectContaining({ code: 'SUMMARY_TIMEOUT', retryable: true }) });
  });

  it('maps unknown errors to a generic SUMMARY_FAILED without leaking details', async () => {
    const bad: Summarizer = { model: 'b', summarize: async () => { throw new Error('boom sk-ant-secret'); } };
    const out = await generateSummary(bad, view as never, 1000);
    expect(out.ok).toBe(false);
    expect(JSON.stringify(out)).not.toContain('sk-ant');
    expect(out).toMatchObject({ error: { code: 'SUMMARY_FAILED' } });
  });

  it('uses the summary language and returns the summary on success', async () => {
    const spy = vi.fn(async (req: SummaryRequest) => summaryFor(req));
    const out = await generateSummary({ model: 'ok', summarize: spy }, view as never, 1000);
    expect(out.ok).toBe(true);
    expect(spy.mock.calls[0]![0].language).toBe('tr');
  });
});
