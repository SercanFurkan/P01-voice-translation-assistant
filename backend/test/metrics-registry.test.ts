import { describe, expect, it } from 'vitest';
import { MetricsRegistry, PIPELINE_SAMPLE_WINDOW, pickQuantile } from '../src/metrics/registry';

function make(opts: ConstructorParameters<typeof MetricsRegistry>[0] = {}) {
  let t = 1_000_000;
  const reg = new MetricsRegistry({ now: () => t, eventLoopDelayP95Ms: () => null, memory: () => ({ rss: 100, heapUsed: 50 }), ...opts });
  return { reg, advance: (ms: number) => void (t += ms) };
}

describe('MetricsRegistry', () => {
  it('starts with zeros and the default window', () => {
    const { reg } = make();
    const s = reg.snapshot();
    expect(s.schemaVersion).toBe(1);
    expect(s.sessions).toEqual({ active: 0, detached: 0, ending: 0, startedTotal: 0, resumedTotal: 0, endedTotal: {}, refusedTotal: {} });
    expect(s.pipelineMs).toEqual({ p50: null, p95: null, samples: 0, window: PIPELINE_SAMPLE_WINDOW });
    expect(s.process).toEqual({ rssBytes: 100, heapUsedBytes: 50, eventLoopDelayP95Ms: null });
    expect(s.cost.limitUsd).toBeNull();
    expect(s.http.byStatusClass).toEqual({ '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 });
  });

  it('counts every sink call', () => {
    const { reg, advance } = make();
    reg.sessionStarted(); reg.sessionStarted(); reg.sessionResumed();
    reg.sessionEnded('user'); reg.sessionEnded('user'); reg.sessionEnded('server_shutdown');
    reg.sessionRefused('SESSION_LIMIT_REACHED'); reg.sessionRefused('CAPACITY_REACHED'); reg.sessionRefused('CAPACITY_REACHED');
    reg.wsRejected('origin'); reg.wsRejected('perIp'); reg.wsRejected('perIp'); reg.wsRejected('unauthenticated'); reg.wsRejected('draining');
    reg.sttReconnect(); reg.sttDown(); reg.sttDown();
    reg.postDiarization('ok'); reg.postDiarization('failed'); reg.postDiarization('ok'); reg.postDiarization('skipped');
    reg.translation(true); reg.translation(true); reg.translation(false);
    reg.notesCall('live', true); reg.notesCall('final', false); reg.notesCall('translation', true); reg.notesCall('live', true);
    reg.error('INTERNAL_ERROR'); reg.error('INTERNAL_ERROR');
    reg.http(200); reg.http(204); reg.http(302); reg.http(404); reg.http(503); reg.http(101);
    advance(5400);
    const s = reg.snapshot();
    expect(s.uptimeSec).toBe(5);
    expect(s.sessions.startedTotal).toBe(2);
    expect(s.sessions.resumedTotal).toBe(1);
    expect(s.sessions.endedTotal).toEqual({ user: 2, server_shutdown: 1 });
    expect(s.sessions.refusedTotal).toEqual({ SESSION_LIMIT_REACHED: 1, CAPACITY_REACHED: 2 });
    expect(s.ws.rejectedTotal).toEqual({ origin: 1, perIp: 2, unauthenticated: 1, draining: 1 });
    expect(s.stt).toEqual({ reconnectsTotal: 1, downTotal: 2, postDiarization: { okTotal: 2, failedTotal: 1, skippedTotal: 1 } });
    expect(s.translation).toEqual({ doneTotal: 2, failedTotal: 1 });
    expect(s.notes).toEqual({ callsTotal: { live: 2, final: 1, translation: 1 }, failedTotal: 1 });
    expect(s.errorsTotal).toEqual({ INTERNAL_ERROR: 2 });
    expect(s.http).toEqual({ requestsTotal: 6, byStatusClass: { '2xx': 2, '3xx': 1, '4xx': 1, '5xx': 1 } });
  });

  it('reads gauges from bound providers', () => {
    const { reg } = make();
    reg.bind({
      sessions: () => ({ active: 2, detached: 1, ending: 3 }),
      wsConnections: () => 7,
      cost: () => ({ day: '2026-12-04', estimateUsd: 1.5, limitUsd: 10, limitReached: false, sttMinutesToday: 12 }),
    });
    const s = reg.snapshot();
    expect(s.sessions).toMatchObject({ active: 2, detached: 1, ending: 3 });
    expect(s.ws.connections).toBe(7);
    expect(s.cost).toEqual({ day: '2026-12-04', estimateUsd: 1.5, limitUsd: 10, limitReached: false, sttMinutesToday: 12 });
  });

  it('uses the same pick rule as Session.logStats', () => {
    const { reg } = make();
    const samples = [900, 100, 500, 300, 700, 200, 800, 400, 600, 1000];
    for (const ms of samples) reg.pipeline(ms);
    const sorted = [...samples].sort((a, b) => a - b);
    const pick = (q: number) => sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
    const s = reg.snapshot();
    expect(s.pipelineMs.p50).toBe(pick(0.5));
    expect(s.pipelineMs.p95).toBe(pick(0.95));
    expect(s.pipelineMs.p50).toBe(500);
    expect(s.pipelineMs.p95).toBe(1000);
    expect(s.pipelineMs.samples).toBe(10);
    expect(pickQuantile([], 0.5)).toBeNull();
  });

  it('wraps the ring and keeps only the newest window samples', () => {
    const { reg } = make({ window: 4 });
    for (const ms of [10, 20, 30, 40, 1000, 2000]) reg.pipeline(ms);
    const s = reg.snapshot();
    expect(s.pipelineMs.samples).toBe(4);
    expect(s.pipelineMs.window).toBe(4);
    expect(s.pipelineMs.p50).toBe(40); // window = 30, 40, 1000, 2000
    expect(s.pipelineMs.p95).toBe(2000);
  });

  it('ignores invalid samples and does not mutate the ring when sorting', () => {
    const { reg } = make({ window: 3 });
    reg.pipeline(NaN); reg.pipeline(-1); reg.pipeline(30); reg.pipeline(10); reg.pipeline(20);
    reg.snapshot();
    reg.pipeline(5); // overwrites 30 (oldest) if the ring order was kept
    const s = reg.snapshot();
    expect(s.pipelineMs.samples).toBe(3);
    expect(s.pipelineMs.p95).toBe(20);
  });

  it('reports the real event-loop delay as null before the first sample, then a number', async () => {
    const reg = new MetricsRegistry();
    try {
      expect(reg.snapshot().process.eventLoopDelayP95Ms).toBeNull();
      await new Promise((r) => setTimeout(r, 120));
      const v = reg.snapshot().process.eventLoopDelayP95Ms;
      expect(typeof v).toBe('number');
      expect(v!).toBeGreaterThanOrEqual(0);
    } finally {
      reg.close();
    }
  });

  it('reports an injected event-loop value', () => {
    const { reg } = make({ eventLoopDelayP95Ms: () => 12.5 });
    expect(reg.snapshot().process.eventLoopDelayP95Ms).toBe(12.5);
  });

  it('never exposes ids, emails or free text', () => {
    const { reg } = make();
    reg.sessionEnded('3f2b8c1e-5d4a-4b6e-9c7d-0a1b2c3d4e5f');
    reg.sessionEnded('user@example.com');
    reg.sessionEnded('Quarterly budget meeting');
    reg.sessionEnded('user');
    const json = JSON.stringify(reg.snapshot());
    expect(json).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    expect(json).not.toContain('@');
    expect(json).not.toContain('Quarterly');
    expect(reg.snapshot().sessions.endedTotal).toEqual({ other: 3, user: 1 });
  });
});
