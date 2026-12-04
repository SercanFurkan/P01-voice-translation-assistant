import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppHandle } from '@p01/backend';
import { api, signup } from './meeting-harness';
import { runConsentedMeeting, startProd, tmpDir } from './prod-env';

const apps: AppHandle[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function dist(): Promise<string> {
  const dir = await tmpDir('p01-dist-');
  dirs.push(dir);
  await mkdir(join(dir, 'assets'));
  await writeFile(join(dir, 'index.html'), '<!doctype html><title>x</title>');
  await writeFile(join(dir, 'assets', 'app.js'), 'console.log(1)');
  return dir;
}

async function boot(overrides: Record<string, string | undefined> = {}) {
  const frontendDistDir = await dist();
  const { app, dataDir } = await startProd(overrides, { frontendDistDir });
  apps.push(app);
  dirs.push(dataDir);
  return app;
}

const COMMON = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-frame-options': 'DENY',
};
const HSTS = 'max-age=31536000; includeSubDomains';
const API_CSP = "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

function expectCommon(res: Response, hsts: boolean) {
  for (const [k, v] of Object.entries(COMMON)) expect(res.headers.get(k), k).toBe(v);
  if (hsts) expect(res.headers.get('strict-transport-security')).toBe(HSTS);
  else expect(res.headers.get('strict-transport-security')).toBeNull();
}

describe('security headers (production, https PUBLIC_BASE_URL)', () => {
  it('index.html and SPA routes carry the html set with the page CSP', async () => {
    const app = await boot();
    for (const path of ['/', '/login', '/meetings/abc']) {
      const res = await fetch(`${app.url}${path}`);
      expect(res.status, path).toBe(200);
      expectCommon(res, true);
      const csp = res.headers.get('content-security-policy')!;
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self'");
      expect(csp).toContain("connect-src 'self' wss://app.example.com");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain('upgrade-insecure-requests');
      expect(csp.match(/script-src[^;]*/)![0]).not.toContain('unsafe-inline');
      expect(res.headers.get('permissions-policy')).toContain('microphone=(self)');
      expect(res.headers.get('cross-origin-opener-policy')).toBe('same-origin');
      expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    }
  });

  it('/assets/* carries the asset set and not the page CSP', async () => {
    const app = await boot();
    const res = await fetch(`${app.url}/assets/app.js`);
    expect(res.status).toBe(200);
    expectCommon(res, true);
    expect(res.headers.get('cross-origin-resource-policy')).toBe('same-origin');
    expect(res.headers.get('content-security-policy')).not.toContain('script-src');
  });

  it('JSON routes and API errors carry the api set (no CORP)', async () => {
    const app = await boot();
    for (const path of ['/api/health', '/healthz', '/api/does-not-exist']) {
      const res = await fetch(`${app.url}${path}`);
      expectCommon(res, true);
      expect(res.headers.get('content-security-policy'), path).toBe(API_CSP);
      expect(res.headers.get('cross-origin-resource-policy'), path).toBeNull();
    }
    const bad = await fetch(`${app.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not json' });
    expect(bad.status).toBeGreaterThanOrEqual(400);
    expectCommon(bad, true);
    expect(bad.headers.get('content-security-policy')).toBe(API_CSP);
    const wrongMethod = await fetch(`${app.url}/api/health`, { method: 'DELETE' });
    expect(wrongMethod.status).toBeGreaterThanOrEqual(400);
    expect(wrongMethod.headers.get('x-content-type-options')).toBe('nosniff');
  });
});

describe('security headers (http PUBLIC_BASE_URL, local mode)', () => {
  it('omit HSTS, wss and upgrade-insecure-requests', async () => {
    const dir = await dist();
    const { app, dataDir } = await startProd({}, { frontendDistDir: dir });
    apps.push(app);
    dirs.push(dataDir);
    await app.close();
    apps.pop();
    const dev = await startProd({ NODE_ENV: 'development', PUBLIC_BASE_URL: 'http://localhost:8787', ALLOWED_ORIGINS: 'http://localhost:8787', AUTH_REQUIRED: 'false' }, { frontendDistDir: dir }, dataDir);
    apps.push(dev.app);
    const page = await fetch(`${dev.app.url}/`);
    expectCommon(page, false);
    const csp = page.headers.get('content-security-policy')!;
    expect(csp).toContain("connect-src 'self';");
    expect(csp).not.toContain('wss:');
    expect(csp).not.toContain('upgrade-insecure-requests');
    const json = await fetch(`${dev.app.url}/api/health`);
    expectCommon(json, false);
  });
});

describe('security headers on a download (attachment)', () => {
  it('transcript download carries nosniff, HSTS and the api CSP', async () => {
    // Production forces auth: the meeting belongs to a signed-up user.
    const { app, dataDir } = await startProd({}, { frontendDistDir: await dist() });
    apps.push(app);
    dirs.push(dataDir);
    const user = await signup(app, 'Ana', 'ana@example.com');
    const { sessionId } = await runConsentedMeeting(app, user.cookie, 1);
    const res = await api(app, `/api/sessions/${sessionId}/transcript?format=md`, { cookie: user.cookie });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/^attachment/);
    expectCommon(res, true);
    expect(res.headers.get('content-security-policy')).toBe(API_CSP);
  });
});
