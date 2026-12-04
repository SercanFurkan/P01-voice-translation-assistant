import { createServer, type Server } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { MetricsResponse } from '@p01/shared';
import type { AppContext } from '../src/context';
import { registerHealthRoute } from '../src/http/routes/health';
import { Router } from '../src/http/router';
import type { HealthProbe, MetricsSource } from '../src/metrics/types';

const TOKEN = 't'.repeat(40);
const SNAPSHOT = { schemaVersion: 1, version: 'x' } as unknown as MetricsResponse;

interface Rig {
  base: string;
  health: { draining: boolean; dbOk: boolean };
  /** Peer address the next requests appear to come from. */
  peer: { value: string | undefined };
}

const servers: Server[] = [];
afterEach(async () => {
  const all = servers.splice(0);
  for (const s of all) s.closeAllConnections();
  await Promise.all(all.map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function rig(metricsToken: string | null = null): Promise<Rig> {
  const health = { draining: false, dbOk: true };
  const peer: Rig['peer'] = { value: undefined };
  const probe: HealthProbe = {
    get draining() {
      return health.draining;
    },
    databaseOk: () => health.dbOk,
  };
  const metrics: MetricsSource = { snapshot: () => SNAPSHOT };
  const app = {
    config: { metricsToken },
    health: probe,
    metrics,
    startedAtMs: Date.now(),
    services: { modes: { stt: 'mock', translate: 'mock', notes: 'mock' } },
  } as unknown as AppContext;
  const router = new Router();
  registerHealthRoute(router);
  const server = createServer((req, res) => {
    if (peer.value !== undefined) Object.defineProperty(req.socket, 'remoteAddress', { value: peer.value, configurable: true });
    void router.handle(req, res, app);
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  return { base: `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`, health, peer };
}

describe('GET /healthz', () => {
  it('is always 200 {status: ok}, also while draining or with a broken DB; HEAD works', async () => {
    const r = await rig();
    r.health.draining = true;
    r.health.dbOk = false;
    const res = await fetch(`${r.base}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers.get('cache-control')).toBe('no-store');
    const head = await fetch(`${r.base}/healthz`, { method: 'HEAD' });
    expect(head.status).toBe(200);
  });
});

describe('GET /readyz', () => {
  it('200 ready when the database is ok and not draining', async () => {
    const r = await rig();
    const res = await fetch(`${r.base}/readyz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ready', checks: { database: 'ok', draining: false } });
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('503 while draining', async () => {
    const r = await rig();
    r.health.draining = true;
    const res = await fetch(`${r.base}/readyz`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready', checks: { database: 'ok', draining: true } });
  });

  it('503 when the database fails', async () => {
    const r = await rig();
    r.health.dbOk = false;
    const res = await fetch(`${r.base}/readyz`);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ status: 'not_ready', checks: { database: 'fail', draining: false } });
  });

  it('HEAD works', async () => {
    const r = await rig();
    expect((await fetch(`${r.base}/readyz`, { method: 'HEAD' })).status).toBe(200);
    r.health.draining = true;
    expect((await fetch(`${r.base}/readyz`, { method: 'HEAD' })).status).toBe(503);
  });
});

describe('GET /api/health', () => {
  it('is unchanged', async () => {
    const r = await rig();
    const body = (await (await fetch(`${r.base}/api/health`)).json()) as { status: string; version: string; uptimeSec: number; services: unknown };
    expect(body.status).toBe('ok');
    expect(body).toHaveProperty('services');
    expect(body).toHaveProperty('uptimeSec');
  });
});

describe('GET /api/metrics with METRICS_TOKEN', () => {
  it('200 with the right Bearer token, even from a non-loopback peer', async () => {
    const r = await rig(TOKEN);
    r.peer.value = '203.0.113.5';
    const res = await fetch(`${r.base}/api/metrics`, { headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await res.json()).toEqual(SNAPSHOT);
  });

  it.each([
    ['missing', undefined],
    ['wrong', 'Bearer ' + 'x'.repeat(40)],
    ['short prefix of the token', `Bearer ${TOKEN.slice(0, 10)}`],
    ['wrong scheme', `Basic ${TOKEN}`],
  ])('404 NOT_FOUND for a %s token', async (_n, auth) => {
    const r = await rig(TOKEN);
    const res = await fetch(`${r.base}/api/metrics`, { headers: auth ? { Authorization: auth } : {} });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe('NOT_FOUND');
  });

  it('loopback alone is not enough once a token is configured', async () => {
    const r = await rig(TOKEN);
    expect((await fetch(`${r.base}/api/metrics`)).status).toBe(404);
  });

  it('HEAD works with the token', async () => {
    const r = await rig(TOKEN);
    expect((await fetch(`${r.base}/api/metrics`, { method: 'HEAD', headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(200);
  });
});

describe('GET /api/metrics without METRICS_TOKEN', () => {
  it('200 for a loopback peer without proxy headers (IPv4, IPv6, mapped)', async () => {
    for (const peer of [undefined, '::1', '::ffff:127.0.0.1', '127.1.2.3']) {
      const r = await rig();
      r.peer.value = peer;
      const res = await fetch(`${r.base}/api/metrics`);
      expect(res.status, String(peer)).toBe(200);
    }
  });

  it.each(['X-Real-IP', 'Via', 'X-Forwarded-Host', 'X-Forwarded-Proto'])('404 when %s is present', async (name) => {
    const r = await rig();
    expect((await fetch(`${r.base}/api/metrics`, { headers: { [name]: 'x' } })).status).toBe(404);
  });

  it('404 when X-Forwarded-For or Forwarded is present', async () => {
    const r = await rig();
    expect((await fetch(`${r.base}/api/metrics`, { headers: { 'X-Forwarded-For': '203.0.113.5' } })).status).toBe(404);
    expect((await fetch(`${r.base}/api/metrics`, { headers: { Forwarded: 'for=203.0.113.5' } })).status).toBe(404);
  });

  it('404 for a non-loopback or unknown peer', async () => {
    for (const peer of ['203.0.113.5', '2001:db8::1', 'unknown']) {
      const r = await rig();
      r.peer.value = peer;
      expect((await fetch(`${r.base}/api/metrics`)).status, peer).toBe(404);
    }
  });

  it('a Bearer header does not open it for a remote peer', async () => {
    const r = await rig();
    r.peer.value = '203.0.113.5';
    expect((await fetch(`${r.base}/api/metrics`, { headers: { Authorization: `Bearer ${TOKEN}` } })).status).toBe(404);
  });
});
