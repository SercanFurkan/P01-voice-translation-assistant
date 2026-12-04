import { afterEach, describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import type { MetricsResponse } from '@p01/shared';
import { DAY_MS, T_START, bootLimits, burstAudio, tryStart, upgrade } from './limits-env';

const sockets: WebSocket[] = [];
afterEach(() => sockets.splice(0).forEach((s) => s.terminate()));

/** Waits on the usage ledger (via metrics), not on how fast the mock STT turns the burst into finals. */
async function untilAudioMinutes(url: string, minutes: number) {
  await expect
    .poll(async () => ((await (await fetch(`${url}/api/metrics`)).json()) as MetricsResponse).cost.sttMinutesToday, { interval: 20, timeout: 10_000 })
    .toBeGreaterThanOrEqual(minutes);
}

const MS_TO_MIDNIGHT = 2 * 3_600_000;

async function endMeeting(client: Awaited<ReturnType<typeof tryStart>>['client']) {
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');
}

describe('per-user and server session limits over the wire', () => {
  it('USER_SESSION_LIMIT: a second meeting of the same user is refused (not retryable), another user is not', async () => {
    const h = await bootLimits({ USER_SESSION_LIMIT: '1' });
    const a1 = await tryStart(h.app, h.ana.cookie);
    expect(a1.ok).toBe(true);
    const a2 = await tryStart(h.app, h.ana.cookie);
    expect(a2.ok).toBe(false);
    if (!a2.ok) {
      expect(a2.error.code).toBe('SESSION_LIMIT_REACHED');
      expect(a2.error.retryable).toBe(false);
    }
    expect((await tryStart(h.app, h.bob.cookie)).ok).toBe(true);
    if (a1.ok) await endMeeting(a1.client);
    expect((await tryStart(h.app, h.ana.cookie)).ok).toBe(true);
  });

  it('SESSION_LIMIT: the server limit refuses everyone with a retryable error', async () => {
    const h = await bootLimits({ SESSION_LIMIT: '2', USER_SESSION_LIMIT: '5' });
    expect((await tryStart(h.app, h.ana.cookie)).ok).toBe(true);
    expect((await tryStart(h.app, h.bob.cookie)).ok).toBe(true);
    const third = await tryStart(h.app, h.ana.cookie);
    expect(third.ok).toBe(false);
    if (!third.ok) {
      expect(third.error.code).toBe('SESSION_LIMIT_REACHED');
      expect(third.error.retryable).toBe(true);
    }
  });
});

describe('daily minutes per user (USER_DAILY_MINUTES)', () => {
  it('refuses with USAGE_LIMIT_REACHED + retryAfterMs, spares the other user, admits the next UTC day, resume still works', async () => {
    const h = await bootLimits({ USER_DAILY_MINUTES: '1' });
    const a = await tryStart(h.app, h.ana.cookie);
    expect(a.ok).toBe(true);
    if (!a.ok) return;
    burstAudio(a.client, 61_000); // over one minute of audio
    await untilAudioMinutes(h.app.url, 1);

    const refused = await tryStart(h.app, h.ana.cookie);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe('USAGE_LIMIT_REACHED');
      expect(refused.error.retryable).toBe(true);
      expect(refused.error.retryAfterMs).toBe(MS_TO_MIDNIGHT);
    }
    expect((await tryStart(h.app, h.bob.cookie)).ok).toBe(true);

    // The running meeting survives a connection drop and resumes although the limit is reached.
    await a.client.disconnect();
    const { MeetingClient } = await import('./meeting-harness');
    const again = await MeetingClient.connect(h.app, { cookie: h.ana.cookie });
    again.resume(a.started);
    await again.waitFor('session.snapshot');
    expect(again.ofType('error')).toHaveLength(0);
    again.socket.terminate();

    h.clock.v = T_START + DAY_MS;
    expect((await tryStart(h.app, h.ana.cookie)).ok).toBe(true);
  });

  it('USER_DAILY_MINUTES=0 switches the limit off', async () => {
    const h = await bootLimits({ USER_DAILY_MINUTES: '0', USER_SESSION_LIMIT: '5' });
    const a = await tryStart(h.app, h.ana.cookie);
    if (!a.ok) throw new Error('unexpected refusal');
    burstAudio(a.client, 61_000);
    await untilAudioMinutes(h.app.url, 1);
    expect((await tryStart(h.app, h.ana.cookie)).ok).toBe(true);
  });
});

describe('per-IP limits behind a trusted proxy', () => {
  it('WS upgrades: 429 + Retry-After per forwarded client, spoofed left entries give no new bucket', async () => {
    const h = await bootLimits({ WS_CONNECTIONS_PER_IP: '2', TRUST_PROXY: 'loopback', AUTH_REQUIRED: 'false' });
    const xff = (v: string) => ({ 'X-Forwarded-For': v });
    expect(await upgrade(h.app, xff('203.0.113.5'), sockets)).toBe('open');
    expect(await upgrade(h.app, xff('203.0.113.5'), sockets)).toBe('open');
    expect(await upgrade(h.app, xff('203.0.113.5'), sockets)).toBe(429);
    expect(await upgrade(h.app, xff('198.51.100.9, 203.0.113.5'), sockets)).toBe(429); // client-supplied left entry ignored
    expect(await upgrade(h.app, xff('203.0.113.6'), sockets)).toBe('open'); // another client of the same proxy
    expect(await upgrade(h.app, {}, sockets)).toBe('open'); // the proxy itself (peer address)
  });

  it('without TRUST_PROXY the header is ignored (all clients share the peer bucket)', async () => {
    const h = await bootLimits({ WS_CONNECTIONS_PER_IP: '1', AUTH_REQUIRED: 'false' });
    expect(await upgrade(h.app, { 'X-Forwarded-For': '203.0.113.5' }, sockets)).toBe('open');
    expect(await upgrade(h.app, { 'X-Forwarded-For': '203.0.113.6' }, sockets)).toBe(429);
  });

  it('pairing start: 429 RATE_LIMITED with Retry-After per forwarded client', async () => {
    const h = await bootLimits({ PAIRING_RATE_LIMIT_IP_MAX: '2', TRUST_PROXY: 'loopback' });
    const pair = (ip: string) => fetch(`${h.app.url}/api/extension/pair`, { method: 'POST', headers: { 'X-Forwarded-For': ip, 'content-type': 'application/json' }, body: '{}' });
    expect((await pair('203.0.113.5')).status).toBe(201);
    expect((await pair('203.0.113.5')).status).toBe(201);
    const limited = await pair('203.0.113.5');
    expect(limited.status).toBe(429);
    expect(limited.headers.get('retry-after')).toBeTruthy();
    expect((await limited.json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect((await pair('203.0.113.7')).status).toBe(201);
  });
});
