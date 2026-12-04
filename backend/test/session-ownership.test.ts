import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { ApiErrorResponse, ErrorMessage, ExtensionTokenResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { canAccessSession } from '../src/http/access';
import { claimLegacySessions } from '../src/storage/claim';
import { startTestApp } from './helpers/app';
import { signup, type Account } from './helpers/auth';
import { makeTmpDir } from './helpers/tmp';
import { TestClient, startMessage } from './helpers/ws-client';

const EXT_ORIGIN = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

async function boot(env: Record<string, string> = {}) {
  const full = { MOCK_MODE: 'true', ALLOWED_ORIGINS: `http://localhost:5173,${EXT_ORIGIN}`, ...env };
  const app = await startTestApp(full, createSpeechServices(full));
  apps.push(app);
  return app;
}

async function connect(app: RunningApp, headers: Record<string, string> = {}) {
  const c = await TestClient.connect(app.url, { headers });
  clients.push(c);
  return c;
}

/** Starts a short meeting as `account` (cookie) or anonymously and ends it. */
async function meeting(app: RunningApp, account?: Account) {
  const c = await connect(app, account ? { cookie: account.cookie } : {});
  c.send(startMessage());
  const started = await c.waitFor('session.started');
  c.sendAudioMs(3000);
  return { c, id: started.sessionId, resumeToken: started.resumeToken };
}

const get = (app: RunningApp, path: string, account?: Account) =>
  fetch(`${app.url}${path}`, { headers: account ? { cookie: account.cookie } : {} });

const fatalError = async (c: TestClient) => (await c.waitFor('error', (m) => m.fatal)) as ErrorMessage;

describe('canAccessSession', () => {
  const ana = { id: 'a', name: 'Ana', email: 'a@x.io' };
  it.each([
    ['a', ana, false, true],
    ['a', ana, true, true],
    ['b', ana, false, false],
    ['a', null, false, false],
    [null, null, false, true],
    [null, ana, false, true],
    [null, ana, true, false],
    [undefined, null, true, false],
  ] as const)('owner %s, user %j, AUTH_REQUIRED=%s → %s', (owner, user, required, expected) => {
    expect(canAccessSession(owner, user, required)).toBe(expected);
  });
});

describe('two users (AUTH_REQUIRED=true)', () => {
  it('the owner reads and streams; another user gets 404 on REST and SESSION_NOT_FOUND on resume', async () => {
    const app = await boot({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const { c, id, resumeToken } = await meeting(app, ana);

    for (const path of [`/api/sessions/${id}`, `/api/sessions/${id}/transcript`, `/api/sessions/${id}/notes`]) {
      expect((await get(app, path, ana)).status).toBe(200);
      const other = await get(app, path, ben);
      expect(other.status).toBe(404);
      expect(((await other.json()) as ApiErrorResponse).error.code).toBe('NOT_FOUND');
      // Identical to an id that does not exist.
      expect((await get(app, path.replace(id, '00000000-0000-4000-8000-000000000000'), ben)).status).toBe(404);
    }
    const regen = await fetch(`${app.url}/api/sessions/${id}/notes`, { method: 'POST', headers: { cookie: ben.cookie } });
    expect(regen.status).toBe(404);
    const exp = await get(app, `/api/sessions/${id}/export?format=zip`, ben);
    expect(exp.status).toBe(404);

    // Ben tries to take over the stream after Ana's socket dropped.
    c.close();
    await c.waitClosed();
    const thief = await connect(app, { cookie: ben.cookie });
    thief.send({ type: 'session.resume', protocolVersion: 2, sessionId: id, resumeToken });
    expect((await fatalError(thief)).error.code).toBe('SESSION_NOT_FOUND');

    // Ana can resume her own session.
    const back = await connect(app, { cookie: ana.cookie });
    back.send({ type: 'session.resume', protocolVersion: 2, sessionId: id, resumeToken });
    await back.waitFor('session.snapshot');
  });

  it('writes ownerId to session.json and keeps the owner after a restart from disk', async () => {
    // Folder storage: this test reads session.json itself (the db backend has no folders).
    const dataDir = makeTmpDir('p01-own-');
    const app = await boot({ AUTH_REQUIRED: 'true', DATA_DIR: dataDir, STORAGE_BACKEND: 'files' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const { c, id } = await meeting(app, ana);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await app.context.store.flush(id);
    const record = JSON.parse(readFileSync(join(dataDir, 'sessions', id, 'session.json'), 'utf8'));
    expect(record.ownerId).toBe(ana.user.id);
    await app.close();
    apps.splice(apps.indexOf(app), 1);

    const again = await boot({ AUTH_REQUIRED: 'true', DATA_DIR: dataDir, STORAGE_BACKEND: 'files' });
    const login = await fetch(`${again.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ana@example.com', password: 'password-123' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect((await fetch(`${again.url}/api/sessions/${id}`, { headers: { cookie } })).status).toBe(200);
    const ben = await signup(again.url, 'Ben', 'ben@example.com');
    expect((await get(again, `/api/sessions/${id}`, ben)).status).toBe(404);
  });

  it('rejects anonymous REST with 401 UNAUTHENTICATED and anonymous browser WS upgrades with 401', async () => {
    const app = await boot({ AUTH_REQUIRED: 'true' });
    const res = await get(app, '/api/sessions/00000000-0000-4000-8000-000000000000');
    expect(res.status).toBe(401);
    expect(((await res.json()) as ApiErrorResponse).error.code).toBe('UNAUTHENTICATED');
    expect(await TestClient.rejectedStatus(app.url, { headers: { origin: 'http://localhost:5173' } })).toBe(401);

    // A non-browser client without any credential may connect but cannot start.
    const c = await connect(app);
    c.send(startMessage());
    expect((await fatalError(c)).error.code).toBe('UNAUTHENTICATED');
  });

  it('keeps the owner after a restart (db backend)', async () => {
    const dataDir = makeTmpDir('p01-own-');
    const app = await boot({ AUTH_REQUIRED: 'true', DATA_DIR: dataDir });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const { c, id } = await meeting(app, ana);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await app.context.store.flush(id);
    await app.close();
    apps.splice(apps.indexOf(app), 1);

    const again = await boot({ AUTH_REQUIRED: 'true', DATA_DIR: dataDir });
    const login = await fetch(`${again.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'ana@example.com', password: 'password-123' }),
    });
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;
    expect((await fetch(`${again.url}/api/sessions/${id}`, { headers: { cookie } })).status).toBe(200);
    const ben = await signup(again.url, 'Ben', 'ben@example.com');
    expect((await get(again, `/api/sessions/${id}`, ben)).status).toBe(404);
  });

  it('rejects anonymous REST with 401 UNAUTHENTICATED and anonymous browser WS upgrades with 401', async () => {
    const app = await boot({ AUTH_REQUIRED: 'true' });
    const res = await get(app, '/api/sessions/00000000-0000-4000-8000-000000000000');
    expect(res.status).toBe(401);
    expect(((await res.json()) as ApiErrorResponse).error.code).toBe('UNAUTHENTICATED');
    expect(await TestClient.rejectedStatus(app.url, { headers: { origin: 'http://localhost:5173' } })).toBe(401);

    // A non-browser client without any credential may connect but cannot start.
    const c = await connect(app);
    c.send(startMessage());
    expect((await fatalError(c)).error.code).toBe('UNAUTHENTICATED');
  });

  it('hides legacy sessions without an owner until they are claimed', async () => {
    // Folder storage: sessions:claim rewrites session.json (the db backend claims rows, see storage-claim.test.ts).
    const dataDir = makeTmpDir('p01-legacy-');
    const anon = await boot({ DATA_DIR: dataDir, STORAGE_BACKEND: 'files' });
    const { c, id } = await meeting(anon);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    await anon.context.store.flush(id);
    await anon.close();
    apps.splice(apps.indexOf(anon), 1);

    const app = await boot({ AUTH_REQUIRED: 'true', DATA_DIR: dataDir, STORAGE_BACKEND: 'files' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    expect((await get(app, `/api/sessions/${id}`, ana)).status).toBe(404);

    const result = await claimLegacySessions(dataDir, ana.user.id);
    expect(result).toEqual({ claimed: [id], skipped: 0 });
    expect((await get(app, `/api/sessions/${id}`, ana)).status).toBe(200);
    expect(await claimLegacySessions(dataDir, 'someone-else')).toEqual({ claimed: [], skipped: 1 });
  });
});

describe('AUTH_REQUIRED=false (anonymous local mode)', () => {
  it('anonymous sessions stay readable without a login', async () => {
    const app = await boot();
    const { id } = await meeting(app);
    expect((await get(app, `/api/sessions/${id}`)).status).toBe(200);
  });

  it('a logged-in user still owns the sessions they start', async () => {
    const app = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const { id } = await meeting(app, ana);
    expect((await get(app, `/api/sessions/${id}`, ana)).status).toBe(200);
    expect((await get(app, `/api/sessions/${id}`, ben)).status).toBe(404);
    expect((await get(app, `/api/sessions/${id}`)).status).toBe(404);
  });
});

describe('extension origin over /ws', () => {
  async function token(app: RunningApp, account: Account): Promise<string> {
    const res = await fetch(`${app.url}/api/extension/token`, { method: 'POST', headers: { cookie: account.cookie } });
    return ((await res.json()) as ExtensionTokenResponse).token;
  }

  it('without auth {token} → fatal UNAUTHENTICATED, even when AUTH_REQUIRED=false', async () => {
    const app = await boot();
    const c = await connect(app, { origin: EXT_ORIGIN });
    c.send(startMessage());
    const err = await fatalError(c);
    expect(err.error.code).toBe('UNAUTHENTICATED');
    expect((await c.waitClosed()).code).toBe(1008);
  });

  it('auth {token} first, then the session belongs to the token user', async () => {
    const app = await boot({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const c = await connect(app, { origin: EXT_ORIGIN });
    c.send({ type: 'auth', token: await token(app, ana) });
    c.send(startMessage());
    const started = await c.waitFor('session.started');
    expect((await get(app, `/api/sessions/${started.sessionId}`, ana)).status).toBe(200);
  });

  it('a revoked or unknown token → fatal UNAUTHENTICATED; an expired one → TOKEN_EXPIRED', async () => {
    const app = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const c1 = await connect(app, { origin: EXT_ORIGIN });
    c1.send({ type: 'auth', token: 'not-a-real-token' });
    expect((await fatalError(c1)).error.code).toBe('UNAUTHENTICATED');

    const t = await token(app, ana);
    await fetch(`${app.url}/api/extension/token`, { method: 'DELETE', headers: { authorization: `Bearer ${t}` } });
    const c2 = await connect(app, { origin: EXT_ORIGIN });
    c2.send({ type: 'auth', token: t });
    expect((await fatalError(c2)).error.code).toBe('UNAUTHENTICATED');

    // Expire a token by moving its expiry into the past.
    const t3 = await token(app, ana);
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(app.config.databasePath);
    db.prepare('UPDATE extension_tokens SET expires_at = 0').run();
    db.close();
    const c3 = await connect(app, { origin: EXT_ORIGIN });
    c3.send({ type: 'auth', token: t3 });
    expect((await fatalError(c3)).error.code).toBe('TOKEN_EXPIRED');
  });

  it('a malformed auth message is fatal', async () => {
    const app = await boot();
    const c = await connect(app, { origin: EXT_ORIGIN });
    c.send({ type: 'auth' });
    expect((await fatalError(c)).error.code).toBe('UNAUTHENTICATED');
  });
});

describe('claimLegacySessions', () => {
  it('only touches ownerless, readable records and keeps their format', async () => {
    const dataDir = makeTmpDir('p01-claim-');
    const { mkdirSync } = await import('node:fs');
    const write = (id: string, record: unknown) => {
      mkdirSync(join(dataDir, 'sessions', id), { recursive: true });
      writeFileSync(join(dataDir, 'sessions', id, 'session.json'), typeof record === 'string' ? record : JSON.stringify(record));
    };
    write('aaaaaaaa-0000-4000-8000-000000000001', { version: 1, sessionId: 'aaaaaaaa-0000-4000-8000-000000000001', config: {} });
    write('aaaaaaaa-0000-4000-8000-000000000002', { version: 2, sessionId: 'aaaaaaaa-0000-4000-8000-000000000002', ownerId: 'x' });
    write('aaaaaaaa-0000-4000-8000-000000000003', '{ broken');
    const res = await claimLegacySessions(dataDir, 'u1');
    expect(res).toEqual({ claimed: ['aaaaaaaa-0000-4000-8000-000000000001'], skipped: 1 });
    const rec = JSON.parse(readFileSync(join(dataDir, 'sessions', 'aaaaaaaa-0000-4000-8000-000000000001', 'session.json'), 'utf8'));
    expect(rec).toEqual({ version: 1, sessionId: 'aaaaaaaa-0000-4000-8000-000000000001', config: {}, ownerId: 'u1' });
    expect(await claimLegacySessions(makeTmpDir('p01-empty-'), 'u1')).toEqual({ claimed: [], skipped: 0 });
  });
});
