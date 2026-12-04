import { afterEach, describe, expect, it } from 'vitest';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { post } from './helpers/auth';

const apps: RunningApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

const PASSWORD = 'password-123';
const COOKIE_BASE = /^minuvo_session=/;

/** Runs signup, login, logout and account delete; returns the Set-Cookie of each. */
async function cookies(env: Record<string, string>) {
  const app = await startTestApp(env);
  apps.push(app);
  const signup = await post(`${app.url}/api/auth/signup`, { name: 'Ana', email: 'ana@example.com', password: PASSWORD });
  const login = await post(`${app.url}/api/auth/login`, { email: 'ana@example.com', password: PASSWORD });
  const cookie = login.headers.get('set-cookie')!.split(';')[0]!;
  const logout = await post(`${app.url}/api/auth/logout`, {}, { Cookie: cookie });
  const login2 = await post(`${app.url}/api/auth/login`, { email: 'ana@example.com', password: PASSWORD });
  const cookie2 = login2.headers.get('set-cookie')!.split(';')[0]!;
  const del = await fetch(`${app.url}/api/account`, {
    method: 'DELETE',
    headers: { 'Content-Type': 'application/json', Cookie: cookie2 },
    body: JSON.stringify({ password: PASSWORD }),
  });
  return { signup, login, logout, del };
}

describe('session cookie Secure attribute (§21.3)', () => {
  it('https PUBLIC_BASE_URL: login, signup, logout and account delete set Secure', async () => {
    const r = await cookies({ PUBLIC_BASE_URL: 'https://minuvo.example' });
    expect(r.signup.status).toBe(201);
    expect(r.login.status).toBe(200);
    expect(r.logout.status).toBe(204);
    expect(r.del.status).toBe(204);
    for (const res of [r.signup, r.login, r.logout, r.del]) {
      const c = res.headers.get('set-cookie')!;
      expect(c).toMatch(COOKIE_BASE);
      expect(c).toContain('; Secure');
      expect(c).toContain('HttpOnly');
      expect(c).toContain('SameSite=Lax');
      expect(c).toContain('Path=/');
    }
  });

  it.each([['http', { PUBLIC_BASE_URL: 'http://minuvo.example' }], ['unset', {}]])('%s base URL: no Secure on any of them', async (_n, env) => {
    const r = await cookies(env);
    for (const res of [r.signup, r.login, r.logout, r.del]) {
      const c = res.headers.get('set-cookie')!;
      expect(c).toMatch(COOKIE_BASE);
      expect(c).not.toContain('Secure');
    }
  });
});
