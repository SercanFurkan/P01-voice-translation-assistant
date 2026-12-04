import { rm } from 'node:fs/promises';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppHandle } from '@p01/backend';
import { createApp } from '@p01/backend';
import { mockServices, safeProdEnv, startProd, tmpDir } from './prod-env';

const apps: AppHandle[] = [];
const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(apps.splice(0).map((app) => app.close()));
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});

async function refusal(overrides: Record<string, string | undefined>): Promise<string> {
  const dir = await tmpDir();
  dirs.push(dir);
  try {
    apps.push(await createApp({ env: safeProdEnv(dir, overrides), services: mockServices() }));
  } catch (err) {
    return (err as Error).message;
  }
  return '';
}

describe('production start (createApp with NODE_ENV=production)', () => {
  it('starts with a complete safe env and serves /healthz', async () => {
    const { app, dataDir } = await startProd();
    apps.push(app);
    dirs.push(dataDir);
    const res = await fetch(`${app.url}/healthz`);
    expect(res.status).toBe(200);
  });

  const cases: Array<[string, Record<string, string | undefined>, string]> = [
    ['MOCK_MODE=true', { MOCK_MODE: 'true' }, 'MOCK_MODE'],
    ['AUTH_REQUIRED=false', { AUTH_REQUIRED: 'false' }, 'AUTH_REQUIRED'],
    ['AUTH_REQUIRED unset', { AUTH_REQUIRED: undefined }, 'AUTH_REQUIRED'],
    ['http PUBLIC_BASE_URL', { PUBLIC_BASE_URL: 'http://app.example.com', ALLOWED_ORIGINS: 'https://app.example.com' }, 'PUBLIC_BASE_URL'],
    ['missing PUBLIC_BASE_URL', { PUBLIC_BASE_URL: undefined }, 'PUBLIC_BASE_URL'],
    ['missing TRUST_PROXY', { TRUST_PROXY: undefined }, 'TRUST_PROXY'],
    ['missing DAILY_COST_LIMIT_USD', { DAILY_COST_LIMIT_USD: undefined }, 'DAILY_COST_LIMIT_USD'],
    ['LOG_LEVEL=debug', { LOG_LEVEL: 'debug' }, 'LOG_LEVEL'],
    ['blank SONIOX_API_KEY', { SONIOX_API_KEY: '' }, 'SONIOX_API_KEY'],
    ['blank ANTHROPIC_API_KEY', { ANTHROPIC_API_KEY: '' }, 'ANTHROPIC_API_KEY'],
    ['missing ALLOWED_ORIGINS', { ALLOWED_ORIGINS: undefined }, 'ALLOWED_ORIGINS'],
    ['REQUIRE_CONSENT=false', { REQUIRE_CONSENT: 'false' }, 'REQUIRE_CONSENT'],
    ['http OAUTH_REDIRECT_BASE_URL', { OAUTH_REDIRECT_BASE_URL: 'http://app.example.com' }, 'OAUTH_REDIRECT_BASE_URL'],
  ];
  it.each(cases)('refuses %s and names the variable', async (_label, overrides, name) => {
    const message = await refusal(overrides);
    expect(message).toContain(name);
  });

  it('never echoes secret values in the refusal', async () => {
    const message = await refusal({ MOCK_MODE: 'true', TRUST_PROXY: undefined, LOG_LEVEL: 'debug', ANTHROPIC_API_KEY: '' });
    expect(message).not.toContain('soniox-dummy-key-value');
    expect(message).not.toContain('m'.repeat(40));
  });

  it('lists all problems at once', async () => {
    const message = await refusal({ MOCK_MODE: 'true', TRUST_PROXY: undefined, LOG_LEVEL: 'debug', DAILY_COST_LIMIT_USD: undefined });
    for (const name of ['MOCK_MODE', 'TRUST_PROXY', 'LOG_LEVEL', 'DAILY_COST_LIMIT_USD']) expect(message).toContain(name);
  });

  it('the same unsafe flags start fine outside production (local dev keeps working)', async () => {
    const dir = await tmpDir();
    dirs.push(dir);
    const app = await createApp({
      env: safeProdEnv(dir, { NODE_ENV: 'development', MOCK_MODE: 'true', AUTH_REQUIRED: 'false', TRUST_PROXY: undefined, DAILY_COST_LIMIT_USD: undefined, LOG_LEVEL: 'debug', PUBLIC_BASE_URL: 'http://localhost:8787' }),
      services: mockServices(),
    });
    apps.push(app);
    expect((await fetch(`${app.url}/healthz`)).status).toBe(200);
  });

  it('login, signup and logout cookies are Secure with the https PUBLIC_BASE_URL', async () => {
    const { app, dataDir } = await startProd();
    apps.push(app);
    dirs.push(dataDir);
    const post = (path: string, body?: unknown) =>
      fetch(`${app.url}${path}`, { method: 'POST', headers: { 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const creds = { name: 'Ana', email: 'ana@example.com', password: 'password-123' };
    const signup = await post('/api/auth/signup', creds);
    expect(signup.status).toBe(201);
    const login = await post('/api/auth/login', { email: creds.email, password: creds.password });
    expect(login.status).toBe(200);
    const logout = await post('/api/auth/logout');
    for (const res of [signup, login, logout]) {
      const cookie = res.headers.get('set-cookie') ?? '';
      expect(cookie).toContain('; Secure');
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Lax');
    }
  });

  it('cookies are not Secure with an http base URL (local mode)', async () => {
    const dir = await tmpDir();
    dirs.push(dir);
    const app = await createApp({
      env: safeProdEnv(dir, { NODE_ENV: 'development', PUBLIC_BASE_URL: 'http://localhost:8787' }),
      services: mockServices(),
    });
    apps.push(app);
    const res = await fetch(`${app.url}/api/auth/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Ana', email: 'ana@example.com', password: 'password-123' }),
    });
    expect(res.status).toBe(201);
    expect(res.headers.get('set-cookie')).not.toContain('Secure');
  });
});
