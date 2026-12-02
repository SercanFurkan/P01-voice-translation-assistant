import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ErrorInfo, SttFinalEvent, SttPartialEvent, SttStreamOptions } from '@p01/shared';
import { silentLogger } from '../src/log';
import { STT_OPEN_SHUTDOWN_WAIT_MS, SttSupervisor, type SupervisorOptions } from '../src/session/stt-supervisor';
import { FakeStt, deferred, err } from './helpers/fakes';

const pcm = (ms: number, fill = 1) => new Uint8Array(ms * 32).fill(fill);

function setup(over: Partial<SupervisorOptions> = {}) {
  const stt = new FakeStt();
  const partials: SttPartialEvent[] = [];
  const finals: SttFinalEvent[] = [];
  const statuses: string[] = [];
  /** [text, streamIndex] of every event, in arrival order. */
  const indexed: Array<[string, number]> = [];
  const warnings: ErrorInfo[] = [];
  const sup = new SttSupervisor({
    provider: stt,
    streamOptions: { languageHints: ['tr', 'en'], audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 }, maxEndpointDelayMs: 1000 },
    events: {
      onPartial: (e, i) => {
        partials.push(e);
        indexed.push([`p:${e.text}`, i]);
      },
      onFinal: (e, i) => {
        finals.push(e);
        indexed.push([`f:${e.text}`, i]);
      },
      onStatus: (s) => statuses.push(s),
      onWarning: (e) => warnings.push(e),
    },
    log: silentLogger,
    backoffMs: [100, 200, 400],
    steadyMs: 1000,
    downAfterMs: 5000,
    ...over,
  });
  const started = async (): Promise<void> => {
    await sup.start();
    statuses.length = 0; // ignore the initial "connected"
  };
  return { sup, stt, partials, finals, statuses, warnings, started, indexed };
}

const total = (chunks: Uint8Array[]) => chunks.reduce((n, c) => n + c.length, 0);

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('basic flow', () => {
  it('start connects, forwards audio and maps stream time to session time', async () => {
    const t = setup();
    await t.started();
    expect(t.sup.status).toBe('connected');
    t.sup.write(pcm(100));
    expect(t.stt.current.written).toHaveLength(1);
    expect(t.sup.totalMs).toBe(100);
    t.stt.current.partial('Hel', 'en', 10);
    t.stt.current.final('Hello.', 'en', 10, 90);
    expect(t.partials[0]).toMatchObject({ text: 'Hel', startMs: 10 });
    expect(t.finals[0]).toMatchObject({ startMs: 10, endMs: 90 });
    expect(t.sup.lastFinalMs).toBe(90);
  });

  it('start rejects when the stream cannot be opened (no retry, no status change)', async () => {
    const t = setup();
    t.stt.openError = err('STT_AUTH_FAILED', false);
    await expect(t.sup.start()).rejects.toMatchObject({ code: 'STT_AUTH_FAILED' });
    expect(t.stt.streams).toHaveLength(1 - 1);
    expect(t.statuses).toEqual([]);
  });
});

describe('drop and reconnect', () => {
  it('reconnects after the first backoff and replays only audio after the last final', async () => {
    const t = setup();
    await t.started();
    for (let i = 0; i < 10; i++) t.sup.write(pcm(100, i + 1)); // 1000 ms
    t.stt.current.final('First.', 'tr', 0, 400);
    t.stt.current.partial('Second par', 'tr', 400);

    t.stt.current.drop(true);
    expect(t.sup.status).toBe('reconnecting');
    expect(t.statuses).toEqual(['reconnecting']);
    expect(t.partials.at(-1)).toMatchObject({ text: '' }); // open partial cleared

    t.sup.write(pcm(100, 11)); // arrives during the outage
    await vi.advanceTimersByTimeAsync(99);
    expect(t.stt.streams).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(t.stt.streams).toHaveLength(2);
    expect(t.sup.status).toBe('connected');
    expect(t.statuses).toEqual(['reconnecting', 'connected']);

    // 1100 ms received, last final ended at 400 -> 700 ms replayed
    const replayed = t.stt.current.written;
    expect(total(replayed)).toBe(700 * 32);
    expect(replayed[0]![0]).toBe(5); // chunk #5 (400..500) is the first replayed one
    expect(replayed.at(-1)![0]).toBe(11);

    // New stream time 0 == session 400 ms
    t.stt.current.final('Second.', 'tr', 0, 300);
    expect(t.finals.at(-1)).toMatchObject({ text: 'Second.', startMs: 400, endMs: 700 });
    expect(t.sup.lastFinalMs).toBe(700);

    // Live audio now flows straight to the new stream
    t.sup.write(pcm(100));
    expect(total(t.stt.current.written)).toBe(800 * 32);
  });

  it('events from the dropped stream are ignored; the old stream is never written again', async () => {
    const t = setup();
    await t.started();
    const old = t.stt.current;
    t.sup.write(pcm(100));
    old.drop(true);
    old.partial('ghost', 'en', 0);
    old.final('ghost.', 'en', 0, 50);
    await vi.advanceTimersByTimeAsync(150);
    expect(t.finals).toEqual([]);
    expect(t.partials.filter((p) => p.text !== '')).toEqual([]);
    t.sup.write(pcm(100));
    expect(old.written).toHaveLength(1);
  });

  it('backs off 100, 200, 400 then steady 1000 ms while opening keeps failing', async () => {
    const t = setup();
    await t.started();
    t.stt.openError = err('STT_UNAVAILABLE', true);
    t.stt.current.drop(true);
    const opens = () => t.stt.openOptions.length; // counts attempts incl. failed ones
    expect(opens()).toBe(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(opens()).toBe(2);
    await vi.advanceTimersByTimeAsync(199);
    expect(opens()).toBe(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(opens()).toBe(3);
    await vi.advanceTimersByTimeAsync(400);
    expect(opens()).toBe(4);
    await vi.advanceTimersByTimeAsync(999);
    expect(opens()).toBe(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(opens()).toBe(5);
    await vi.advanceTimersByTimeAsync(1000);
    expect(opens()).toBe(6);

    t.stt.openError = null; // service is back
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sup.status).toBe('connected');
    expect(opens()).toBe(7);
  });

  it('goes "down" with one STT_UNAVAILABLE warning after downAfterMs, keeps retrying and recovers', async () => {
    const t = setup();
    await t.started();
    t.stt.openError = err('STT_UNAVAILABLE', true);
    t.stt.current.drop(true);
    await vi.advanceTimersByTimeAsync(4999);
    expect(t.sup.status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(2);
    expect(t.sup.status).toBe('down');
    expect(t.warnings.filter((w) => w.code === 'STT_UNAVAILABLE')).toHaveLength(1);
    expect(t.warnings[0]).toMatchObject({ retryable: true });
    await vi.advanceTimersByTimeAsync(5000);
    expect(t.warnings.filter((w) => w.code === 'STT_UNAVAILABLE')).toHaveLength(1);

    t.stt.openError = null;
    await vi.advanceTimersByTimeAsync(1000);
    expect(t.sup.status).toBe('connected');
    expect(t.statuses).toEqual(['reconnecting', 'down', 'connected']);
  });

  it('a non-retryable close (auth/quota) does not retry: status down + warning', async () => {
    const t = setup();
    await t.started();
    t.stt.current.close({ reason: 'error', error: { code: 'STT_QUOTA_EXCEEDED', message: 'no credit', retryable: false } });
    expect(t.sup.status).toBe('down');
    expect(t.warnings).toEqual([{ code: 'STT_QUOTA_EXCEEDED', message: 'no credit', retryable: false }]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.stt.streams).toHaveLength(1);
  });

  it('a non-retryable open failure while reconnecting stops the retries', async () => {
    const t = setup();
    await t.started();
    t.stt.openError = err('STT_AUTH_FAILED', false);
    t.stt.current.drop(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.sup.status).toBe('down');
    expect(t.warnings.map((w) => w.code)).toEqual(['STT_AUTH_FAILED']);
    const attempts = t.stt.openOptions.length;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(t.stt.openOptions.length).toBe(attempts);
  });

  it('respects retryAfterMs from a rate-limited close', async () => {
    const t = setup();
    await t.started();
    t.stt.current.close({ reason: 'error', error: { code: 'STT_RATE_LIMITED', message: 'slow down', retryable: true, retryAfterMs: 700 } });
    await vi.advanceTimersByTimeAsync(699);
    expect(t.stt.streams).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2);
    expect(t.stt.streams).toHaveLength(2);
  });

  it('a "completed" close that nobody asked for is treated as a drop', async () => {
    const t = setup();
    await t.started();
    t.stt.current.close({ reason: 'completed' });
    expect(t.sup.status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(100);
    expect(t.stt.streams).toHaveLength(2);
  });

  it('an outage longer than the ring buffer skips audio and warns AUDIO_BUFFER_OVERFLOW', async () => {
    const t = setup({ ringMs: 1000 });
    await t.started();
    t.sup.write(pcm(500));
    t.stt.current.final('One.', 'tr', 0, 500);
    t.stt.openError = err('STT_UNAVAILABLE', true);
    t.stt.current.drop(true);
    for (let i = 0; i < 30; i++) t.sup.write(pcm(100)); // 3 s of audio while down, ring keeps 1 s
    t.stt.openError = null;
    await vi.advanceTimersByTimeAsync(2000);
    expect(t.sup.status).toBe('connected');
    expect(t.warnings.some((w) => w.code === 'AUDIO_BUFFER_OVERFLOW')).toBe(true);
    expect(total(t.stt.current.written)).toBe(1000 * 32); // only the last second is replayed
    t.stt.current.final('Two.', 'tr', 0, 400);
    expect(t.finals.at(-1)).toMatchObject({ startMs: 2500, endMs: 2900 }); // offset = ring start (3500 - 1000)
  });

  it('no overflow warning when everything needed is still buffered', async () => {
    const t = setup();
    await t.started();
    t.sup.write(pcm(1000));
    t.stt.current.drop(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.warnings).toEqual([]);
  });
});

describe('pause / resume (detached client)', () => {
  it('pause flushes the stream (trailing final delivered); resume opens a new one without replaying finalized audio', async () => {
    const t = setup();
    await t.started();
    t.sup.write(pcm(1000));
    t.stt.current.onEndEmit = () => t.stt.current.final('Tail.', 'tr', 0, 900);
    await t.sup.pause();
    expect(t.stt.streams[0]!.ended).toBe(true);
    expect(t.finals.map((f) => f.text)).toEqual(['Tail.']);

    t.sup.write(pcm(200)); // client buffered audio flushed right after the snapshot
    expect(t.stt.streams).toHaveLength(1); // nothing reopened yet
    t.sup.resume();
    expect(t.sup.status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(0);
    expect(t.stt.streams).toHaveLength(2);
    expect(t.sup.status).toBe('connected');
    expect(total(t.stt.current.written)).toBe(200 * 32); // only audio received after the pause
    t.stt.current.final('After.', 'en', 0, 150);
    expect(t.finals.at(-1)).toMatchObject({ startMs: 1000, endMs: 1150 });
  });

  it('immediate resume waits for the prior stream to flush before replaying new audio', async () => {
    const t = setup();
    await t.started();
    t.sup.write(pcm(1000, 1));
    const prior = t.stt.current;
    const finish = deferred<void>();
    const end = prior.end.bind(prior);
    prior.onEndEmit = () => prior.final('Tail.', 'tr', 0, 900);
    vi.spyOn(prior, 'end').mockImplementation(async () => {
      await finish.promise;
      await end();
    });

    const pausing = t.sup.pause();
    t.sup.resume();
    t.sup.write(pcm(200, 2));
    await vi.advanceTimersByTimeAsync(1);
    expect(t.stt.streams).toHaveLength(1);
    expect(prior.written.map((chunk) => chunk[0])).toEqual([1]);

    finish.resolve();
    await pausing;
    await vi.advanceTimersByTimeAsync(1);
    expect(t.stt.streams).toHaveLength(2);
    expect(total(t.stt.current.written)).toBe(200 * 32);
    expect(t.stt.current.written.map((chunk) => chunk[0])).toEqual([2]);
    prior.partial('Stale partial.');
    prior.final('Stale final.');
    t.stt.current.final('After.', 'en', 0, 150);
    expect(t.partials).toEqual([]);
    expect(t.finals.map(({ text, startMs, endMs }) => [text, startMs, endMs])).toEqual([
      ['Tail.', 0, 900],
      ['After.', 1000, 1150],
    ]);
  });

  it('pause with a hanging stream aborts it and replays from the last final on resume', async () => {
    const t = setup();
    await t.started();
    t.sup.write(pcm(1000));
    t.stt.current.final('Done.', 'tr', 0, 300);
    t.stt.current.end = () => new Promise(() => {});
    const paused = t.sup.pause();
    await vi.advanceTimersByTimeAsync(3001);
    await paused;
    expect(t.stt.streams[0]!.aborted).toBe(true);
    t.sup.resume();
    await vi.advanceTimersByTimeAsync(0);
    expect(total(t.stt.current.written)).toBe(700 * 32);
  });

  it('a drop while paused is ignored (no reconnect storm)', async () => {
    const t = setup();
    await t.started();
    await t.sup.pause();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.stt.streams).toHaveLength(1);
  });
});

describe('end / abort / rotation', () => {
  it('end flushes with the given timeout and stops everything', async () => {
    const t = setup();
    await t.started();
    t.stt.current.onEndEmit = () => t.stt.current.final('Last.', 'tr', 0, 100);
    await t.sup.end(1000);
    expect(t.finals.map((f) => f.text)).toEqual(['Last.']);
    t.sup.write(pcm(100));
    expect(t.sup.totalMs).toBe(0); // ignored after end
  });

  it('end during an outage cancels pending reconnects', async () => {
    const t = setup();
    await t.started();
    t.stt.current.drop(true);
    await t.sup.end(1000);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.stt.streams).toHaveLength(1);
  });

  it('abort closes the stream immediately', async () => {
    const t = setup();
    await t.started();
    t.sup.abort();
    expect(t.stt.current.aborted).toBe(true);
  });

  it('ends without waiting for a pending reconnect and bounds the wait for its shutdown cleanup', async () => {
    const t = setup();
    await t.started();
    const finish = deferred<void>();
    const open = t.stt.openStream.bind(t.stt);
    vi.spyOn(t.stt, 'openStream').mockImplementationOnce(async (options, handlers) => {
      const stream = await open(options, handlers);
      await finish.promise;
      return stream;
    });
    t.stt.current.drop(true);
    await vi.advanceTimersByTimeAsync(100);
    expect(t.stt.streams).toHaveLength(2);
    await t.sup.end(1000);

    const completed = vi.fn();
    const cleanup = t.sup.abort();
    void cleanup?.then(completed);
    await vi.advanceTimersByTimeAsync(STT_OPEN_SHUTDOWN_WAIT_MS - 1);
    expect(completed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await cleanup;
    expect(completed).toHaveBeenCalledOnce();

    finish.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(t.stt.streams.every((s) => s.aborted || s.closed)).toBe(true);
    expect(t.sup.status).toBe('reconnecting');
  });

  it('rotates a long-running stream without losing or duplicating audio', async () => {
    const t = setup({ rotateAfterMs: 10_000 });
    await t.started();
    t.sup.write(pcm(1000));
    t.stt.current.onEndEmit = () => t.stt.current.final('Before rotation.', 'tr', 0, 1000);
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(50);
    expect(t.stt.streams).toHaveLength(2);
    expect(t.stt.streams[0]!.ended).toBe(true);
    expect(t.sup.status).toBe('connected'); // never left "connected"
    expect(t.statuses).toEqual([]);
    expect(total(t.stt.current.written)).toBe(0); // everything was finalized by the flush
    t.sup.write(pcm(100));
    t.stt.current.final('After.', 'en', 0, 100);
    expect(t.finals.map((f) => [f.text, f.startMs, f.endMs])).toEqual([
      ['Before rotation.', 0, 1000],
      ['After.', 1000, 1100],
    ]);
  });
});

describe('stream index (speaker labels are stream-scoped)', () => {
  it('the first stream is 0 and every event carries the index of its stream', async () => {
    const t = setup();
    await t.started();
    t.stt.current.partial('a', 'tr', 0, '1');
    t.stt.current.final('A.', 'tr', 0, 100, '1');
    expect(t.indexed).toEqual([['p:a', 0], ['f:A.', 0]]);
    expect(t.finals[0]!.speaker).toBe('1'); // the raw label passes through untouched
    expect(t.partials[0]!.speaker).toBe('1');
  });

  it('a reconnect after a drop opens stream 1, then 2', async () => {
    const t = setup();
    await t.started();
    t.sup.write(pcm(500));
    t.stt.current.drop();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.stt.streams).toHaveLength(2);
    t.stt.current.final('B.', 'tr', 0, 100);
    t.stt.current.drop();
    await vi.advanceTimersByTimeAsync(200);
    t.stt.current.final('C.', 'tr', 0, 100);
    expect(t.indexed.filter(([k]) => k.startsWith('f:'))).toEqual([['f:B.', 1], ['f:C.', 2]]);
  });

  it('failed open attempts do not use up an index', async () => {
    const t = setup();
    await t.started();
    t.sup.write(pcm(500));
    t.stt.openError = err('STT_UNAVAILABLE', true);
    t.stt.current.drop();
    await vi.advanceTimersByTimeAsync(100 + 200); // two failed attempts
    t.stt.openError = null;
    await vi.advanceTimersByTimeAsync(400);
    t.stt.current.final('After.', 'tr', 0, 100);
    expect(t.indexed.at(-1)).toEqual(['f:After.', 1]);
  });

  it('pause then resume (client detached and back) gives a new index', async () => {
    const t = setup();
    await t.started();
    t.sup.write(pcm(500));
    await t.sup.pause();
    t.sup.resume();
    await vi.advanceTimersByTimeAsync(1);
    t.stt.current.final('Back.', 'tr', 0, 100);
    expect(t.indexed.at(-1)).toEqual(['f:Back.', 1]);
  });

  it('a late final of a draining stream keeps the old index while the new stream already has the next one', async () => {
    const t = setup();
    await t.started();
    t.sup.write(pcm(1000));
    const prior = t.stt.current;
    const finish = deferred<void>();
    const end = prior.end.bind(prior);
    vi.spyOn(prior, 'end').mockImplementation(async () => {
      await finish.promise;
      prior.final('Late.', 'tr', 0, 900, '1');
      await end();
    });
    const pausing = t.sup.pause();
    t.sup.resume();
    finish.resolve();
    await pausing;
    await vi.advanceTimersByTimeAsync(1);
    t.stt.current.final('Fresh.', 'tr', 0, 100, '1');
    expect(t.indexed.filter(([k]) => k.startsWith('f:'))).toEqual([['f:Late.', 0], ['f:Fresh.', 1]]);
  });

  it('rotation opens the next stream with the next index', async () => {
    const t = setup({ rotateAfterMs: 10_000 });
    await t.started();
    t.sup.write(pcm(1000));
    t.stt.current.onEndEmit = () => t.stt.current.final('Before.', 'tr', 0, 1000, '1');
    await vi.advanceTimersByTimeAsync(10_001);
    expect(t.stt.streams).toHaveLength(2);
    t.stt.current.final('After.', 'tr', 0, 100, '1');
    expect(t.indexed.filter(([k]) => k.startsWith('f:'))).toEqual([['f:Before.', 0], ['f:After.', 1]]);
  });
});

describe('fallback options after STT_BAD_REQUEST on the first stream', () => {
  const badRequest = { reason: 'error', error: { code: 'STT_BAD_REQUEST', message: 'bad', retryable: false } } as const;
  const plain: SttStreamOptions = { languageHints: ['tr'], audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 }, maxEndpointDelayMs: 1000 };
  function withFallback() {
    const calls: ErrorInfo[] = [];
    const t = setup({
      streamOptions: { ...plain, diarization: true },
      fallback: { streamOptions: { ...plain }, onFallback: (e) => calls.push(e) },
    });
    return { ...t, calls };
  }

  it('reopens once with the fallback options, replays the buffered audio into the new stream and gives it index 0', async () => {
    const t = withFallback();
    await t.started();
    t.sup.write(pcm(300, 7));
    t.stt.current.close(badRequest);
    expect(t.sup.status).toBe('reconnecting');
    await vi.advanceTimersByTimeAsync(1);
    expect(t.stt.streams).toHaveLength(2);
    expect(t.stt.openOptions[0]).toMatchObject({ diarization: true });
    expect('diarization' in t.stt.openOptions[1]!).toBe(false);
    expect(total(t.stt.current.written)).toBe(300 * 32);
    expect(t.stt.current.written[0]![0]).toBe(7);
    expect(t.calls).toHaveLength(1);
    expect(t.warnings).toEqual([]);
    t.stt.current.final('Merhaba.', 'tr', 0, 100);
    expect(t.indexed.at(-1)).toEqual(['f:Merhaba.', 0]);
    expect(t.sup.status).toBe('connected');
  });

  it('a second STT_BAD_REQUEST ends in give-up (down + warning), without another reopen', async () => {
    const t = withFallback();
    await t.started();
    t.stt.current.close(badRequest);
    await vi.advanceTimersByTimeAsync(1);
    t.stt.current.close(badRequest);
    expect(t.sup.status).toBe('down');
    expect(t.warnings).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(t.stt.streams).toHaveLength(2);
    expect(t.calls).toHaveLength(1);
  });

  it('no fallback once a later stream (index > 0) is the one that fails', async () => {
    const t = withFallback();
    await t.started();
    t.sup.write(pcm(200));
    t.stt.current.drop();
    await vi.advanceTimersByTimeAsync(100);
    expect(t.stt.streams).toHaveLength(2);
    t.stt.current.close(badRequest);
    expect(t.sup.status).toBe('down');
    expect(t.calls).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(t.stt.streams).toHaveLength(2);
  });

  it('no fallback after a final was received', async () => {
    const t = withFallback();
    await t.started();
    t.stt.current.final('A.', 'tr', 0, 100);
    t.stt.current.close(badRequest);
    expect(t.sup.status).toBe('down');
    expect(t.calls).toHaveLength(0);
  });

  it('without fallback options the rejection gives up as before', async () => {
    const t = setup();
    await t.started();
    t.stt.current.close(badRequest);
    expect(t.sup.status).toBe('down');
  });
});
