import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { post } from './helpers/auth';
import { createLogger } from '../src/log';
import { bootUsage, type UsageApp } from './helpers/usage-app';
import { tick } from './helpers/fakes';

let h: UsageApp;
const sockets: WebSocket[] = [];
afterEach(async () => {
  for (const s of sockets.splice(0)) s.terminate();
  await h?.app.close();
});

type Outcome = { status: 'open'; ws: WebSocket } | { status: number; retryAfter: string | undefined };

/** Opens /ws; resolves with the open socket or the HTTP status of a refused upgrade. */
function open(headers: Record<string, string> = {}): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${h.app.url.replace('http', 'ws')}/ws`, { headers });
    sockets.push(ws);
    ws.once('open', () => resolve({ status: 'open', ws }));
    ws.once('unexpected-response', (_req, res) => {
      resolve({ status: res.statusCode ?? 0, retryAfter: res.headers['retry-after'] as string | undefined });
      res.resume();
    });
    ws.once('error', (err) => {
      if (!/Unexpected server response/.test(err.message)) reject(err);
    });
  });
}
const status = (o: Outcome): number | 'open' => o.status;
async function closeAndWait(o: Outcome): Promise<void> {
  if (o.status !== 'open') return;
  o.ws.close();
  for (let i = 0; i < 100 && h.app.gateway.connectionCount > 0 && o.ws.readyState !== WebSocket.CLOSED; i++) await tick(5);
  await tick(20);
}

describe('per-IP WebSocket limit (WS_CONNECTIONS_PER_IP)', () => {
  it('refuses the upgrade over the limit with 429 + Retry-After: 10, releases on close, counts it, warns once without the address', async () => {
    const lines: string[] = [];
    h = await bootUsage({ env: { WS_CONNECTIONS_PER_IP: '2' }, accounts: false, logger: createLogger({ level: 'info', sink: (l) => lines.push(l) }) });
    const a = await open();
    const b = await open();
    expect([status(a), status(b)]).toEqual(['open', 'open']);
    const c = await open();
    expect(c).toEqual({ status: 429, retryAfter: '10' });
    await open();
    await open();
    expect(h.app.context.metrics.snapshot().ws.rejectedTotal.perIp).toBe(3);
    expect(lines.filter((l) => l.includes('ws per-ip limit'))).toHaveLength(1); // once per key per minute
    expect(lines.filter((l) => l.includes('ws per-ip limit')).join('')).not.toContain('127.0.0.1');
    await closeAndWait(a);
    expect(status(await open())).toBe('open');
  });

  it('keys behind a trusted proxy by the forwarded address; without TRUST_PROXY the header is ignored', async () => {
    h = await bootUsage({ env: { WS_CONNECTIONS_PER_IP: '1', TRUST_PROXY: 'loopback' }, accounts: false });
    expect(status(await open({ 'X-Forwarded-For': '203.0.113.5' }))).toBe('open');
    expect(status(await open({ 'X-Forwarded-For': '203.0.113.5' }))).toBe(429);
    expect(status(await open({ 'X-Forwarded-For': '203.0.113.6' }))).toBe('open'); // another client of the same proxy
    await h.app.close();
    sockets.splice(0).forEach((s) => s.terminate());
    h = await bootUsage({ env: { WS_CONNECTIONS_PER_IP: '1' }, accounts: false });
    expect(status(await open({ 'X-Forwarded-For': '203.0.113.5' }))).toBe('open');
    expect(status(await open({ 'X-Forwarded-For': '203.0.113.6' }))).toBe(429); // spoofed header gives no new bucket
  });

  it('checks the origin before the limit and counts origin and unauthenticated rejections', async () => {
    h = await bootUsage({ env: { WS_CONNECTIONS_PER_IP: '1', AUTH_REQUIRED: 'true' }, accounts: false });
    expect(status(await open({ Origin: 'https://evil.example' }))).toBe(403);
    expect(status(await open({ Origin: new URL(h.app.url).origin }))).toBe(401);
    const m = h.app.context.metrics.snapshot().ws.rejectedTotal;
    expect(m).toMatchObject({ origin: 1, unauthenticated: 1, perIp: 0 });
  });

  it('a refused upgrade does not hold a slot', async () => {
    h = await bootUsage({ env: { WS_CONNECTIONS_PER_IP: '1', AUTH_REQUIRED: 'true' }, accounts: false });
    for (let i = 0; i < 3; i++) expect(status(await open({ Origin: new URL(h.app.url).origin }))).toBe(401);
    expect(h.app.context.metrics.snapshot().ws.rejectedTotal.perIp).toBe(0);
  });
});

describe('pairing limit from config', () => {
  it('POST /api/extension/pair honours PAIRING_RATE_LIMIT_IP_MAX', async () => {
    h = await bootUsage({ env: { PAIRING_RATE_LIMIT_IP_MAX: '2' }, accounts: false });
    const pair = () => post(`${h.app.url}/api/extension/pair`, {});
    expect((await pair()).status).toBe(201);
    expect((await pair()).status).toBe(201);
    const res = await pair();
    expect(res.status).toBe(429);
    expect(res.headers.get('retry-after')).toBeTruthy();
  });
});
