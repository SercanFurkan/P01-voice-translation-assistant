import { afterEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { createLogger } from '../src/log';
import { bootUsage, audio, speak, startSession, type UsageApp } from './helpers/usage-app';
import { DatabaseSync } from 'node:sqlite';

let h: UsageApp | undefined;
afterEach(async () => {
  await h?.app.close();
  h = undefined;
});

const upgradeStatus = (url: string): Promise<number | 'open'> =>
  new Promise((resolve) => {
    const ws = new WebSocket(`${url.replace('http', 'ws')}/ws`);
    ws.once('open', () => {
      ws.terminate();
      resolve('open');
    });
    ws.once('unexpected-response', (_req, res) => {
      resolve(res.statusCode ?? 0);
      res.resume();
    });
    ws.once('error', () => {});
  });

describe('security headers on every response', () => {
  it('API responses, errors and 404s carry the api header set', async () => {
    h = await bootUsage({ accounts: false });
    for (const path of ['/api/health', '/api/does-not-exist', '/healthz']) {
      const res = await fetch(`${h.app.url}${path}`);
      expect(res.headers.get('x-content-type-options'), path).toBe('nosniff');
      expect(res.headers.get('content-security-policy'), path).toContain("default-src 'none'");
      expect(res.headers.get('x-frame-options'), path).toBe('DENY');
    }
  });

  it('static files get the html and asset sets', async () => {
    const { mkdirSync, writeFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    const { makeTmpDir } = await import('./helpers/tmp');
    const dist = makeTmpDir('p01-dist-');
    mkdirSync(join(dist, 'assets'));
    writeFileSync(join(dist, 'index.html'), '<!doctype html><title>x</title>');
    writeFileSync(join(dist, 'assets', 'app.js'), 'console.log(1)');
    const { startApp } = await import('../src/app');
    const { silentLogger } = await import('../src/log');
    const { createFakeServices } = await import('./helpers/fake-services');
    const app = await startApp({ env: { PORT: '0', HOST: '127.0.0.1', MOCK_MODE: 'true', DATA_DIR: makeTmpDir('p01-data-') }, services: createFakeServices(), logger: silentLogger, frontendDistDir: dist });
    try {
      const page = await fetch(`${app.url}/some/spa/route`);
      expect(page.headers.get('content-security-policy')).toContain("script-src 'self'");
      expect(page.headers.get('permissions-policy')).toContain('microphone=(self)');
      const asset = await fetch(`${app.url}/assets/app.js`);
      expect(asset.headers.get('cross-origin-resource-policy')).toBe('same-origin');
      expect(asset.headers.get('content-security-policy')).toBeNull(); // assets do not inherit the API CSP (default-src 'none')
    } finally {
      await app.close();
    }
  });

  it('counts http requests by status class', async () => {
    h = await bootUsage({ accounts: false });
    await fetch(`${h.app.url}/api/health`);
    await fetch(`${h.app.url}/api/nope`);
    await new Promise((r) => setTimeout(r, 20));
    const m = h.app.context.metrics.snapshot().http;
    expect(m.byStatusClass['2xx']).toBeGreaterThanOrEqual(1);
    expect(m.byStatusClass['4xx']).toBeGreaterThanOrEqual(1);
    expect(m.requestsTotal).toBeGreaterThanOrEqual(2);
  });
});

describe('drain and shutdown', () => {
  it('beginDrain flips readiness and refuses new upgrades with 503 while sessions keep running', async () => {
    h = await bootUsage({ accounts: false });
    expect(h.app.context.health.draining).toBe(false);
    expect(h.app.context.health.databaseOk()).toBe(true);
    expect(await upgradeStatus(h.app.url)).toBe('open');
    const a = await startSession(h, null);
    h.app.beginDrain();
    h.app.beginDrain(); // idempotent
    expect(h.app.context.health.draining).toBe(true);
    expect(await upgradeStatus(h.app.url)).toBe(503);
    expect(h.app.context.metrics.snapshot().ws.rejectedTotal.draining).toBe(1);
    // a running session is untouched until close()
    await speak(h, a.sink);
    expect(a.sink.ofType('translation.final')).toHaveLength(1);
    expect(a.session.hasEnded).toBe(false);
  });

  it('close() ends running sessions with server_shutdown, flushes usage last and stays idempotent', async () => {
    h = await bootUsage({ accounts: false });
    const a = await startSession(h, null);
    a.session.writeAudio(audio(1500));
    await speak(h, a.sink);
    const db = h.app.config.databasePath;
    const closing = h.app.close();
    expect(h.app.context.health.draining).toBe(true); // /readyz is 503 during close()
    await Promise.all([closing, h.app.close()]);
    expect(a.sink.ofType('session.ended')[0]).toMatchObject({ reason: 'server_shutdown' });
    const raw = new DatabaseSync(db);
    try {
      expect(Number(raw.prepare('SELECT stt_audio_ms AS a FROM usage_sessions').get()!.a)).toBe(1500);
      expect(Number(raw.prepare('SELECT COUNT(*) AS n FROM usage_sessions WHERE notes_final_calls >= 0').get()!.n)).toBe(1);
    } finally {
      raw.close();
    }
    h = undefined;
  });

  it('logs the production warnings once at startup', async () => {
    const lines: string[] = [];
    const env = {
      NODE_ENV: 'production', MOCK_MODE: 'false', AUTH_REQUIRED: 'true', PUBLIC_BASE_URL: 'https://minuvo.example', TRUST_PROXY: 'loopback',
      DAILY_COST_LIMIT_USD: '50', SONIOX_API_KEY: 'k'.repeat(20), ANTHROPIC_API_KEY: 'k'.repeat(20), ALLOWED_ORIGINS: 'https://minuvo.example',
      LOG_LEVEL: 'info', STORAGE_BACKEND: 'files',
    };
    const { startApp } = await import('../src/app');
    const { createFakeServices } = await import('./helpers/fake-services');
    const { makeTmpDir } = await import('./helpers/tmp');
    const app = await startApp({
      env: { PORT: '0', HOST: '127.0.0.1', DATA_DIR: makeTmpDir('p01-data-'), ...env },
      services: createFakeServices(),
      logger: createLogger({ level: 'info', sink: (l) => lines.push(l) }),
    }).catch((err: unknown) => err as Error);
    if (app instanceof Error) {
      // The safe env of this test may be stricter than expected; the check itself is covered in production-check.test.ts.
      throw app;
      return;
    }
    try {
      const warnings = lines.map((l) => JSON.parse(l) as { level: string; msg: string }).filter((l) => l.level === 'warn' && l.msg.includes('STORAGE_BACKEND=files'));
      expect(warnings).toHaveLength(1);
    } finally {
      await app.close();
    }
  });
});
