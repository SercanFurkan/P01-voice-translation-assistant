import { describe, expect, it } from 'vitest';
import type { MetricsResponse } from '@p01/shared';
import { DAY_MS, T_START, bootLimits, burstAudio, tryStart } from './limits-env';
import { MeetingClient } from './meeting-harness';

// Price table of limits-env: 10 micro-USD per audio ms, so 2 s of audio cost $0.02 and a $0.01 limit trips on it.
// Tests wait on the ledger (metrics), never on how fast the mock STT turns a big audio burst into finals.
const metrics = async (url: string) => (await (await fetch(`${url}/api/metrics`)).json()) as MetricsResponse;
async function untilSttMinutes(url: string, atLeast: number) {
  await expect.poll(async () => (await metrics(url)).cost.sttMinutesToday, { interval: 20, timeout: 10_000 }).toBeGreaterThanOrEqual(atLeast);
}
describe('daily cost guard end to end', () => {
  it('refuses new sessions with CAPACITY_REACHED while the running one keeps translating, next UTC day admits', async () => {
    const h = await bootLimits({ DAILY_COST_LIMIT_USD: '0.01', USER_DAILY_MINUTES: '0', USER_SESSION_LIMIT: '5' });
    const a = await tryStart(h.app, h.ana.cookie);
    if (!a.ok) throw new Error('first session must be admitted');
    expect((await tryStart(h.app, h.bob.cookie)).ok).toBe(true); // $0 so far
    burstAudio(a.client, 2_000); // $0.02 > limit
    await expect.poll(async () => (await metrics(h.app.url)).cost.limitReached, { interval: 20, timeout: 10_000 }).toBe(true);

    const refused = await tryStart(h.app, h.bob.cookie);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('CAPACITY_REACHED');
      expect(refused.error.retryable).toBe(true);
      expect(refused.error.retryAfterMs).toBe(2 * 3_600_000);
    }

    // The running session continues: more audio -> more finals with translations -> notes at the end.
    const finals = a.client.ofType('transcript.final').length;
    burstAudio(a.client, 10_000);
    await a.client.waitFor('transcript.final', (m) => m.segment.index >= finals, undefined, 10_000);
    await a.client.waitFor('translation.final');
    a.client.send({ type: 'session.end' });
    await a.client.waitFor('notes.status', ({ notes }) => notes.variants.every(({ status }) => status === 'ready'));

    const snap = await metrics(h.app.url);
    expect(snap.cost).toMatchObject({ limitUsd: 0.01, limitReached: true });
    expect(snap.sessions.refusedTotal.CAPACITY_REACHED).toBeGreaterThanOrEqual(1);

    h.clock.v = T_START + DAY_MS;
    expect((await tryStart(h.app, h.bob.cookie)).ok).toBe(true);
    const next = await (await fetch(`${h.app.url}/api/metrics`)).json() as { cost: { day: string; limitReached: boolean } };
    expect(next.cost).toMatchObject({ day: '2026-12-05', limitReached: false });
  });

  it('a session detached while the guard trips can still resume', async () => {
    const h = await bootLimits({ DAILY_COST_LIMIT_USD: '0.01' });
    const a = await tryStart(h.app, h.ana.cookie);
    if (!a.ok) throw new Error('first session must be admitted');
    burstAudio(a.client, 2_000);
    await expect.poll(async () => (await metrics(h.app.url)).cost.limitReached, { interval: 20, timeout: 10_000 }).toBe(true);
    expect((await tryStart(h.app, h.bob.cookie)).ok).toBe(false);
    await a.client.disconnect();
    const again = await MeetingClient.connect(h.app, { cookie: h.ana.cookie });
    again.resume(a.started);
    await again.waitFor('session.snapshot');
    again.socket.terminate();
  });

  it('without DAILY_COST_LIMIT_USD nothing is refused however much audio ran', async () => {
    const h = await bootLimits({ USER_DAILY_MINUTES: '0', USER_SESSION_LIMIT: '5' });
    const a = await tryStart(h.app, h.ana.cookie);
    if (!a.ok) throw new Error('first session must be admitted');
    burstAudio(a.client, 120_000); // two audio minutes, no limit configured
    await untilSttMinutes(h.app.url, 2);
    expect((await tryStart(h.app, h.bob.cookie)).ok).toBe(true);
  });
});
