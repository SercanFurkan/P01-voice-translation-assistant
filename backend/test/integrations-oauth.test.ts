import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, IntegrationsResponse } from '@p01/shared';
import { createLogger } from '../src/log';
import { startTestApp } from './helpers/app';
import { post, signup } from './helpers/auth';
import { bootIntegrations, connect, get, INTEGRATION_ENV, login, startConnect, stopIntegrations, type IntegrationHarness } from './helpers/integrations';

let h: IntegrationHarness;
afterEach(async () => {
  if (h) await stopIntegrations(h);
});

async function boot() {
  h = await bootIntegrations();
  const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
  return { ...h, base: h.app.url, ana };
}

const cb = (base: string, provider: string, state: string, extra = 'code=c1') => `${base}/api/integrations/${provider}/callback?${extra}&state=${encodeURIComponent(state)}`;
const tokenRequests = () => h.fakes.notion.count('POST', '/v1/oauth/token') + h.fakes.google.count('POST', '/token');

describe('GET /api/integrations/:provider/connect', () => {
  it('302 to the Notion authorize URL with the contract params, no-store', async () => {
    const { base, ana } = await boot();
    const res = await get(`${base}/api/integrations/notion/connect`, ana.cookie);
    expect(res.status).toBe(302);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const url = new URL(res.headers.get('location')!);
    expect(url.origin + url.pathname).toBe(`${h.fakes.notion.url}/v1/oauth/authorize`);
    const q = url.searchParams;
    expect(q.get('client_id')).toBe('notion-client-id');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('owner')).toBe('user');
    expect(q.get('redirect_uri')).toBe('http://localhost:8787/api/integrations/notion/callback');
    expect(q.get('state')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.has('code_challenge')).toBe(false);
  });

  it('302 to Google with PKCE S256, offline access, only the drive.file scope and no include_granted_scopes', async () => {
    const { base, ana } = await boot();
    const { location } = await startConnect(base, 'google-docs', ana.cookie);
    const q = location.searchParams;
    expect(q.get('client_id')).toBe('google-client-id');
    expect(q.get('scope')).toBe('https://www.googleapis.com/auth/drive.file');
    expect(q.get('access_type')).toBe('offline');
    expect(q.get('prompt')).toBe('consent');
    expect(q.get('response_type')).toBe('code');
    expect(q.get('code_challenge_method')).toBe('S256');
    expect(q.get('code_challenge')).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(q.has('include_granted_scopes')).toBe(false);
    expect(q.get('redirect_uri')).toBe('http://localhost:8787/api/integrations/google-docs/callback');
  });

  it('401 without a cookie, 404 for an unknown provider', async () => {
    const { base, ana } = await boot();
    const anon = await get(`${base}/api/integrations/notion/connect`);
    expect(anon.status).toBe(401);
    expect(((await anon.json()) as ApiErrorResponse).error.code).toBe('UNAUTHENTICATED');
    expect((await get(`${base}/api/integrations/slack/connect`, ana.cookie)).status).toBe(404);
  });

  it('503 for a provider without client credentials', async () => {
    h = await bootIntegrations({ NOTION_CLIENT_SECRET: '' });
    const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
    expect((await get(`${h.app.url}/api/integrations/notion/connect`, ana.cookie)).status).toBe(503);
    const list = (await (await get(`${h.app.url}/api/integrations`, ana.cookie)).json()) as IntegrationsResponse;
    expect(list.providers.map((p) => [p.provider, p.available])).toEqual([['notion', false], ['google-docs', true]]);
  });
});

describe('GET /api/integrations/:provider/callback', () => {
  it('success: exchanges the code, stores only ciphertext, lists the connection without tokens', async () => {
    const { base, ana } = await boot();
    const { state } = await startConnect(base, 'notion', ana.cookie);
    const res = await get(cb(base, 'notion', state, 'code=the-code'), ana.cookie);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/app/integrations?provider=notion&result=connected');

    const req = h.fakes.notion.requests.find((r) => r.path === '/v1/oauth/token')!;
    expect(req.headers.authorization).toBe(`Basic ${Buffer.from('notion-client-id:notion-client-secret-xyz').toString('base64')}`);
    expect(req.headers['notion-version']).toBe('2022-06-28');
    expect(req.json()).toEqual({ grant_type: 'authorization_code', code: 'the-code', redirect_uri: 'http://localhost:8787/api/integrations/notion/callback' });

    const row = h.app.context.integrations.store.find(ana.user.id, 'notion')!;
    expect(row.status).toBe('connected');
    expect(row.accountLabel).toBe('Acme Workspace');
    expect(row.tokenCiphertext).not.toContain('notion-access-1');
    expect(row.tokenCiphertext).toMatch(/^v1\./);

    const listRes = await get(`${base}/api/integrations`, ana.cookie);
    const text = await listRes.text();
    expect(text).not.toMatch(/notion-access-1|token|secret/i);
    const list = JSON.parse(text) as IntegrationsResponse;
    expect(list.enabled).toBe(true);
    expect(list.providers[0]).toMatchObject({ provider: 'notion', available: true, status: 'connected', accountLabel: 'Acme Workspace' });
    expect(list.providers[1]).toMatchObject({ provider: 'google-docs', status: 'not_connected', connectedAt: null });
  });

  it('Google: sends the PKCE verifier matching the challenge, client secret in the form, keeps the refresh token', async () => {
    const { base, ana } = await boot();
    const { state, location } = await startConnect(base, 'google-docs', ana.cookie);
    await get(cb(base, 'google-docs', state), ana.cookie);
    const form = new URLSearchParams(h.fakes.google.requests.find((r) => r.path === '/token')!.text());
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('client_secret')).toBe('google-client-secret-xyz');
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(location.searchParams.get('code_challenge'));
    const row = h.app.context.integrations.store.find(ana.user.id, 'google-docs')!;
    expect(row.scopes).toEqual(['https://www.googleapis.com/auth/drive.file']);
    expect(row.tokenCiphertext).not.toMatch(/google-(access|refresh)/);
  });

  it('rejects an unknown, missing, reused or expired state with 400 and never calls the token endpoint', async () => {
    const { base, ana } = await boot();
    const unknown = await get(cb(base, 'notion', 'nope'), ana.cookie);
    expect(unknown.status).toBe(400);
    expect(((await unknown.json()) as ApiErrorResponse).error).toMatchObject({ code: 'INVALID_MESSAGE', message: 'Invalid or expired OAuth state.' });
    expect((await get(`${base}/api/integrations/notion/callback?code=c`, ana.cookie)).status).toBe(400);

    const expired = await startConnect(base, 'notion', ana.cookie);
    h.clock.now += 10 * 60_000 + 1;
    expect((await get(cb(base, 'notion', expired.state), ana.cookie)).status).toBe(400);
    expect(tokenRequests()).toBe(0);

    const first = await startConnect(base, 'notion', ana.cookie);
    expect((await get(cb(base, 'notion', first.state), ana.cookie)).status).toBe(302);
    expect(tokenRequests()).toBe(1);
    expect((await get(cb(base, 'notion', first.state), ana.cookie)).status).toBe(400);
    expect(tokenRequests()).toBe(1);
  });

  it('rejects a state of another provider, another user, or another login session (and burns it)', async () => {
    const { base, ana } = await boot();
    const bob = await signup(base, 'Bob', 'bob@example.com');
    const anaSecondLogin = await login(base, 'ana@example.com');
    expect(anaSecondLogin).not.toBe(ana.cookie);

    const forProvider = await startConnect(base, 'notion', ana.cookie);
    expect((await get(cb(base, 'google-docs', forProvider.state), ana.cookie)).status).toBe(400);

    const a = await startConnect(base, 'notion', ana.cookie);
    expect((await get(cb(base, 'notion', a.state), bob.cookie)).status).toBe(400);
    const b = await startConnect(base, 'notion', ana.cookie);
    expect((await get(cb(base, 'notion', b.state), anaSecondLogin)).status).toBe(400);
    expect(tokenRequests()).toBe(0);
    // a mismatching attempt consumes the state: the rightful owner cannot use it afterwards either
    expect((await get(cb(base, 'notion', a.state), ana.cookie)).status).toBe(400);
    expect(tokenRequests()).toBe(0);
  });

  it('keeps at most 5 pending states per user (the oldest is dropped)', async () => {
    const { base, ana } = await boot();
    const states: string[] = [];
    for (let i = 0; i < 6; i++) states.push((await startConnect(base, 'notion', ana.cookie)).state);
    expect((await get(cb(base, 'notion', states[0]!), ana.cookie)).status).toBe(400);
    expect((await get(cb(base, 'notion', states[5]!), ana.cookie)).status).toBe(302);
  });

  it('provider error with a valid state redirects with result=denied, no token request', async () => {
    const { base, ana } = await boot();
    const { state } = await startConnect(base, 'notion', ana.cookie);
    const res = await get(cb(base, 'notion', state, 'error=access_denied'), ana.cookie);
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('/app/integrations?provider=notion&result=denied');
    expect(tokenRequests()).toBe(0);
  });

  it('a failing token exchange redirects with result=error and stores nothing', async () => {
    const { base, ana } = await boot();
    h.fakes.notion.on('POST', '/v1/oauth/token', { status: 400, json: { error: 'invalid_grant' } });
    const { state } = await startConnect(base, 'notion', ana.cookie);
    const res = await get(cb(base, 'notion', state), ana.cookie);
    expect(res.headers.get('location')).toBe('/app/integrations?provider=notion&result=error');
    expect(h.app.context.integrations.store.find(ana.user.id, 'notion')).toBeNull();
  });
});

describe('DELETE /api/integrations/:provider', () => {
  it('revokes at the provider, deletes the row and is idempotent', async () => {
    const { base, ana } = await boot();
    await connect(base, 'notion', ana.cookie);
    await connect(base, 'google-docs', ana.cookie);
    const del = () => fetch(`${base}/api/integrations/notion`, { method: 'DELETE', headers: { Cookie: ana.cookie } });
    expect((await del()).status).toBe(204);
    expect(h.fakes.notion.requests.find((r) => r.path === '/v1/oauth/revoke')!.json()).toEqual({ token: 'notion-access-1' });
    expect(h.app.context.integrations.store.find(ana.user.id, 'notion')).toBeNull();
    expect((await del()).status).toBe(204);
    expect(h.fakes.notion.count('POST', '/v1/oauth/revoke')).toBe(1);

    expect((await fetch(`${base}/api/integrations/google-docs`, { method: 'DELETE', headers: { Cookie: ana.cookie } })).status).toBe(204);
    // Google revokes the refresh token
    expect(new URLSearchParams(h.fakes.google.requests.find((r) => r.path === '/revoke')!.text()).get('token')).toBe('google-refresh-1');
  });

  it('deletes the row even when the revoke call fails', async () => {
    const { base, ana } = await boot();
    await connect(base, 'notion', ana.cookie);
    h.fakes.notion.on('POST', '/v1/oauth/revoke', { status: 500 });
    expect((await fetch(`${base}/api/integrations/notion`, { method: 'DELETE', headers: { Cookie: ana.cookie } })).status).toBe(204);
    expect(h.app.context.integrations.store.find(ana.user.id, 'notion')).toBeNull();
  });

  it("does not touch another user's connection; needs a cookie and an allowed Origin", async () => {
    const { base, ana } = await boot();
    const bob = await signup(base, 'Bob', 'bob@example.com');
    await connect(base, 'notion', ana.cookie);
    await fetch(`${base}/api/integrations/notion`, { method: 'DELETE', headers: { Cookie: bob.cookie } });
    expect(h.app.context.integrations.store.find(ana.user.id, 'notion')).not.toBeNull();
    expect((await fetch(`${base}/api/integrations/notion`, { method: 'DELETE' })).status).toBe(401);
    expect((await fetch(`${base}/api/integrations/notion`, { method: 'DELETE', headers: { Cookie: ana.cookie, Origin: 'https://evil.example' } })).status).toBe(403);
    expect(h.app.context.integrations.store.find(ana.user.id, 'notion')).not.toBeNull();
  });
});

describe('integrations disabled (no TOKEN_ENCRYPTION_KEY)', () => {
  it('starts, warns once without values, answers 503 and lists enabled:false', async () => {
    const lines: string[] = [];
    const app = await startTestApp(
      { ...INTEGRATION_ENV, TOKEN_ENCRYPTION_KEY: '' },
      undefined,
      { logger: createLogger({ level: 'debug', sink: (l) => lines.push(l) }) },
    );
    try {
      const warns = lines.map((l) => JSON.parse(l) as { level: string; msg: string }).filter((l) => l.msg.startsWith('integrations disabled'));
      expect(warns).toEqual([expect.objectContaining({ level: 'warn', msg: 'integrations disabled: TOKEN_ENCRYPTION_KEY missing or invalid' })]);
      const ana = await signup(app.url, 'Ana', 'ana@example.com');
      for (const path of ['/api/integrations/notion/connect', '/api/integrations/notion/callback?code=c&state=s']) {
        const res = await get(`${app.url}${path}`, ana.cookie);
        expect(res.status).toBe(503);
        expect(((await res.json()) as ApiErrorResponse).error).toEqual({ code: 'INTERNAL_ERROR', message: 'Integrations are not configured on this server.', retryable: false });
      }
      expect((await fetch(`${app.url}/api/integrations/notion`, { method: 'DELETE', headers: { Cookie: ana.cookie } })).status).toBe(503);
      const list = (await (await get(`${app.url}/api/integrations`, ana.cookie)).json()) as IntegrationsResponse;
      expect(list.enabled).toBe(false);
      expect(list.providers.every((p) => !p.available && p.status === 'not_connected')).toBe(true);
    } finally {
      await app.close();
    }
  });
});

void post;
