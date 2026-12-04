import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, ExtensionPairStartResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { post } from './helpers/auth';

const apps: RunningApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

async function boot(env: Record<string, string> = {}) {
  const app = await startTestApp(env);
  apps.push(app);
  return app;
}

const pair = (app: RunningApp, headers: Record<string, string> = {}) => post(`${app.url}/api/extension/pair`, {}, headers);

describe('POST /api/extension/pair limits (ARCHITECTURE §21.6)', () => {
  it('201 with the pairing for the first requests', async () => {
    const app = await boot();
    const res = await pair(app);
    expect(res.status).toBe(201);
    expect(((await res.json()) as ExtensionPairStartResponse).pairingId).toEqual(expect.any(String));
  });

  it('the 11th request from one IP is 429 RATE_LIMITED with Retry-After', async () => {
    const app = await boot();
    for (let i = 0; i < 10; i++) expect((await pair(app)).status).toBe(201);
    const res = await pair(app);
    expect(res.status).toBe(429);
    expect(((await res.json()) as ApiErrorResponse).error.code).toBe('RATE_LIMITED');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  it('forwarded IPs are separate buckets behind a trusted proxy', async () => {
    const app = await boot({ TRUST_PROXY: 'loopback' });
    const a = { 'X-Forwarded-For': '203.0.113.1' };
    for (let i = 0; i < 10; i++) expect((await pair(app, a)).status).toBe(201);
    expect((await pair(app, a)).status).toBe(429);
    expect((await pair(app, { 'X-Forwarded-For': '203.0.113.2' })).status).toBe(201);
  });

  it('X-Forwarded-For is ignored without TRUST_PROXY', async () => {
    const app = await boot();
    for (let i = 0; i < 10; i++) await pair(app, { 'X-Forwarded-For': `203.0.113.${i}` });
    expect((await pair(app, { 'X-Forwarded-For': '203.0.113.99' })).status).toBe(429);
  });
});
