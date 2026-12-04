import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { AccountExportFile, ApiErrorResponse } from '@p01/shared';
import { startApp, type RunningApp } from '../src/app';
import { createLogger, silentLogger } from '../src/log';
import { post, signup, type Account } from './helpers/auth';
import { CapturingSink } from './helpers/fakes';
import { FakeMeetingRepository } from './helpers/fake-meeting-repository';
import { INTEGRATION_ENV, connect } from './helpers/integrations';
import { startFakeProviders, type FakeProviders } from './helpers/fake-providers';
import { makeTmpDir } from './helpers/tmp';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
const fakes: FakeProviders[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
  for (const f of fakes.splice(0)) await f.close();
});

const PASSWORD = 'password-123';
const T0 = Date.UTC(2026, 2, 1);

async function boot(env: Record<string, string> = {}, repo: FakeMeetingRepository | null = new FakeMeetingRepository(), logLines?: string[]) {
  const full = { MOCK_MODE: 'true', ...INTEGRATION_ENV, ...env };
  const providers = await startFakeProviders();
  fakes.push(providers);
  const app = await startApp({
    env: { PORT: '0', HOST: '127.0.0.1', DATA_DIR: makeTmpDir('p01-data-'), STORAGE_BACKEND: 'files', ...full },
    services: createSpeechServices(full),
    logger: logLines ? createLogger({ level: 'debug', sink: (l) => logLines.push(l) }) : silentLogger,
    integrationEndpoints: providers.endpoints,
    notionGapMs: 0,
    ...(repo ? { meetingRepository: repo } : {}),
  });
  apps.push(app);
  return { app, repo, providers };
}

const send = (app: RunningApp, method: string, path: string, cookie?: string, body?: unknown, headers: Record<string, string> = {}) =>
  fetch(`${app.url}${path}`, {
    method,
    headers: { ...(cookie ? { Cookie: cookie } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
  });
const del = (app: RunningApp, cookie?: string, password: unknown = PASSWORD, headers: Record<string, string> = {}) =>
  send(app, 'DELETE', '/api/account', cookie, typeof password === 'object' ? password : { password }, headers);

/** An ended meeting owned by `owner`, mirrored into the fake repository. */
async function meeting(app: RunningApp, repo: FakeMeetingRepository, owner: Account | null, startedAtMs: number, title: string | null = null) {
  const session = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink(), owner?.user.id ?? null);
  await session.end('user');
  await session.settled();
  repo.add({ sessionId: session.id, ownerId: owner?.user.id ?? null, startedAtMs, endedAtMs: startedAtMs + 1000, userTitle: title });
  return session.id;
}

const errorOf = async (res: Response) => ((await res.json()) as ApiErrorResponse).error;

describe('DELETE /api/account', () => {
  it('401 without a cookie (also when AUTH_REQUIRED=false) and with only an extension token', async () => {
    const { app } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    expect((await del(app)).status).toBe(401);
    const { token } = app.context.auth.issueExtensionToken(ana.user.id);
    expect((await del(app, undefined, PASSWORD, { Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it('403 INVALID_CREDENTIALS for a wrong password; nothing is deleted', async () => {
    const { app, repo } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const sid = await meeting(app, repo!, ana, T0);
    const res = await del(app, ana.cookie, 'wrong-password');
    expect(res.status).toBe(403);
    expect(await errorOf(res)).toMatchObject({ code: 'INVALID_CREDENTIALS', message: 'Password is incorrect.' });
    expect(repo!.has(sid)).toBe(true);
    expect((await send(app, 'GET', '/api/auth/me', ana.cookie)).status).toBe(200);
  });

  it('429 with Retry-After after the login limit', async () => {
    const { app } = await boot({ LOGIN_RATE_LIMIT_MAX: '3' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com'); // 1 of 3
    expect((await del(app, ana.cookie, 'bad-password')).status).toBe(403);
    expect((await del(app, ana.cookie, 'bad-password')).status).toBe(403);
    const res = await del(app, ana.cookie, 'bad-password');
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect((await errorOf(res)).code).toBe('RATE_LIMITED');
  });

  it.each([[{}], [{ password: '' }], [{ password: 5 }], [{ password: 'a'.repeat(1025) }], [{ password: PASSWORD, extra: 1 }], ['[]'], ['{bad']])('400 for body %j', async (body) => {
    const { app } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const res = await send(app, 'DELETE', '/api/account', ana.cookie, body);
    expect(res.status).toBe(400);
  });

  it('415 for a wrong content type, 403 for a foreign origin', async () => {
    const { app } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    expect((await send(app, 'DELETE', '/api/account', ana.cookie, '{"password":"x"}', { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await del(app, ana.cookie, PASSWORD, { Origin: 'https://evil.example' })).status).toBe(403);
  });

  it('409 INVALID_STATE while an owned meeting is live; nothing is deleted', async () => {
    const { app, repo } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const done = await meeting(app, repo!, ana, T0);
    const c = await TestClient.connect(app.url, { headers: { Cookie: ana.cookie } });
    clients.push(c);
    c.send(startMessage({}, 3));
    const { sessionId } = await c.waitFor('session.started');
    repo!.add({ sessionId, ownerId: ana.user.id, startedAtMs: T0 + 5, state: 'active', endedAtMs: null });
    const res = await del(app, ana.cookie);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatchObject({ code: 'INVALID_STATE', message: 'End your running meeting first.' });
    expect(repo!.has(done)).toBe(true);
    expect(c.closeInfo).toBeNull();
    expect((await send(app, 'GET', '/api/auth/me', ana.cookie)).status).toBe(200);
  });

  it('409 also for a live session that has no row yet; nothing changed, the user is unblocked again', async () => {
    const { app, repo } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const done = await meeting(app, repo!, ana, T0);
    const socket = await TestClient.connect(app.url, { headers: { Cookie: ana.cookie } });
    clients.push(socket);
    const live = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, new CapturingSink(), ana.user.id);
    expect(repo!.sessionIdsOwnedBy(ana.user.id)).toEqual([done]); // the starting session is not in the repository
    const res = await del(app, ana.cookie);
    expect(res.status).toBe(409);
    expect(repo!.has(done)).toBe(true);
    await new Promise((r) => setTimeout(r, 30));
    expect(socket.closeInfo).toBeNull(); // sockets untouched: the live check comes before anything destructive
    // not blocked any more
    const second = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, new CapturingSink(), ana.user.id);
    await second.end('user');
    await live.end('user');
    await live.settled();
    expect((await del(app, ana.cookie)).status).toBe(204);
  });

  it('a session.start while the provider revocation is pending is refused (INVALID_STATE) and nothing keeps running', async () => {
    const { app, repo, providers } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    await meeting(app, repo!, ana, T0);
    await connect(app.url, 'notion', ana.cookie);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    providers.notion.on('POST', '/v1/oauth/revoke', async () => {
      await gate;
      return { json: {} };
    });
    const deleting = del(app, ana.cookie);
    for (let i = 0; i < 100 && providers.notion.count('POST', '/v1/oauth/revoke') === 0; i++) await new Promise((r) => setTimeout(r, 10));
    expect(providers.notion.count('POST', '/v1/oauth/revoke')).toBe(1);

    // the cookie still works while the revocation hangs: this is the race
    const c = await TestClient.connect(app.url, { headers: { Cookie: ana.cookie } });
    clients.push(c);
    c.send(startMessage({}, 3));
    const error = await c.waitFor('error');
    expect(error).toMatchObject({ fatal: true, error: { code: 'INVALID_STATE', message: 'This account is being deleted.', retryable: false } });
    expect(app.context.sessions.runningCount()).toBe(0);
    expect(app.context.sessions.hasLiveSessionOf(ana.user.id)).toBe(false);

    release();
    expect((await deleting).status).toBe(204);
    expect(app.context.sessions.runningCount()).toBe(0);
  });

  it('two concurrent deletions: the second answers 409 and does not unblock the first', async () => {
    const { app, repo, providers } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    await meeting(app, repo!, ana, T0);
    await connect(app.url, 'notion', ana.cookie);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    providers.notion.on('POST', '/v1/oauth/revoke', async () => {
      await gate;
      return { json: {} };
    });
    const first = del(app, ana.cookie);
    for (let i = 0; i < 100 && providers.notion.count('POST', '/v1/oauth/revoke') === 0; i++) await new Promise((r) => setTimeout(r, 10));
    const second = await del(app, ana.cookie);
    expect(second.status).toBe(409);
    expect(await errorOf(second)).toMatchObject({ code: 'INVALID_STATE', message: 'Account deletion already in progress.' });
    // the first deletion is still blocking new sessions
    await expect(app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, new CapturingSink(), ana.user.id)).rejects.toMatchObject({ code: 'INVALID_STATE' });
    release();
    expect((await first).status).toBe(204);
  });

  it('503 in files mode', async () => {
    const { app } = await boot({ STORAGE_BACKEND: 'files' }, null);
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    expect((await del(app, ana.cookie)).status).toBe(503);
    expect((await send(app, 'GET', '/api/account/export', ana.cookie)).status).toBe(503);
  });

  it('deletes meetings, the account and everything cascaded; others stay; sockets close with 1008', async () => {
    const lines: string[] = [];
    const { app, repo, providers } = await boot({}, new FakeMeetingRepository(), lines);
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const a1 = await meeting(app, repo!, ana, T0, 'Gizli başlık');
    const a2 = await meeting(app, repo!, ana, T0 + 10);
    const b1 = await meeting(app, repo!, ben, T0 + 20);
    const loose = await meeting(app, repo!, null, T0 + 30);
    await connect(app.url, 'notion', ana.cookie);
    const { token } = app.context.auth.issueExtensionToken(ana.user.id);
    const socket = await TestClient.connect(app.url, { headers: { Cookie: ana.cookie } });
    clients.push(socket);

    const res = await del(app, ana.cookie);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(res.headers.get('set-cookie')).toMatch(/minuvo_session=;.*(Max-Age=0|Expires=)/i);

    for (const id of [a1, a2]) {
      expect(repo!.has(id)).toBe(false);
      expect(existsSync(join(app.config.dataDir, 'sessions', id))).toBe(false);
    }
    for (const id of [b1, loose]) {
      expect(repo!.has(id)).toBe(true);
      expect(existsSync(join(app.config.dataDir, 'sessions', id))).toBe(true);
    }
    expect((await send(app, 'GET', '/api/auth/me', ana.cookie)).status).toBe(401);
    expect((await post(`${app.url}/api/auth/login`, { email: 'ana@example.com', password: PASSWORD })).status).toBe(401);
    expect(() => app.context.auth.verifyExtensionToken(token)).toThrow();
    expect((await send(app, 'GET', '/api/auth/me', ben.cookie)).status).toBe(200);
    expect(providers.notion.count('POST', '/v1/oauth/revoke')).toBe(1);
    await new Promise((r) => setTimeout(r, 50));
    expect(socket.closeInfo?.code).toBe(1008);
    const log = lines.join('\n');
    expect(log).toContain('account deleted');
    expect(log).not.toContain('Gizli');
    expect(log).not.toContain(PASSWORD);
  });

  it('a failure ends in 500 and a repeat continues where it stopped', async () => {
    const { app, repo } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const a1 = await meeting(app, repo!, ana, T0);
    repo!.failDeleteOnce = true;
    const first = await del(app, ana.cookie);
    expect(first.status).toBe(500);
    expect((await errorOf(first)).retryable).toBe(true);
    expect((await send(app, 'GET', '/api/auth/me', ana.cookie)).status).toBe(200);
    expect((await del(app, ana.cookie)).status).toBe(204);
    expect(repo!.has(a1)).toBe(false);
  });
});

describe('GET /api/account/export', () => {
  it('401 without a cookie or with a bearer token only', async () => {
    const { app } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    expect((await send(app, 'GET', '/api/account/export')).status).toBe(401);
    const { token } = app.context.auth.issueExtensionToken(ana.user.id);
    expect((await send(app, 'GET', '/api/account/export', undefined, undefined, { Authorization: `Bearer ${token}` })).status).toBe(401);
  });

  it('streams the account and only its meetings, oldest first, with titles, as an attachment', async () => {
    const lines: string[] = [];
    const { app, repo } = await boot({}, new FakeMeetingRepository(), lines);
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const newer = await meeting(app, repo!, ana, T0 + 100, 'Yeni toplantı');
    const older = await meeting(app, repo!, ana, T0);
    await meeting(app, repo!, ben, T0 + 50);
    await meeting(app, repo!, null, T0 + 60);
    const res = await send(app, 'GET', '/api/account/export', ana.cookie);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/json; charset=utf-8');
    expect(res.headers.get('content-disposition')).toMatch(/^attachment; filename="minuvo-export-\d{4}-\d{2}-\d{2}\.json"$/);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const text = await res.text();
    const file = JSON.parse(text) as AccountExportFile;
    expect(file.schemaVersion).toBe(1);
    expect(file.account).toMatchObject({ id: ana.user.id, name: 'Ana', email: 'ana@example.com' });
    expect(file.account.createdAt).toMatch(/^\d{4}-/);
    expect(file.sessions.map((s) => s.sessionId)).toEqual([older, newer]);
    expect(file.sessions[1]).toMatchObject({ title: 'Yeni toplantı', customTitle: true, state: 'ended', segments: [], speakers: [], finalNotes: [], liveNotes: null, consent: null });
    expect(file.sessions[0]).toMatchObject({ title: null, customTitle: false });
    expect(text).not.toContain('password');
    expect(text).not.toContain('ben@example.com');
    const log = lines.find((l) => l.includes('account exported'));
    expect(JSON.parse(log!)).toMatchObject({ userId: ana.user.id, sessions: 2 });
    expect(log).not.toContain('Yeni toplantı');
  });

  it('writes the usage records of the account after the sessions (numbers only, other users excluded)', async () => {
    const { app } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const start = (owner: Account) => app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink(), owner.user.id);
    const mine = await start(ana);
    mine.writeAudio(new Uint8Array(2000 * 32));
    const theirs = await start(ben);
    theirs.writeAudio(new Uint8Array(500 * 32));
    const res = await send(app, 'GET', '/api/account/export', ana.cookie);
    const text = await res.text();
    const file = JSON.parse(text) as AccountExportFile;
    expect(Object.keys(file)).toEqual(['schemaVersion', 'exportedAt', 'account', 'sessions', 'usage']);
    expect(file.usage).toHaveLength(1);
    expect(file.usage![0]).toMatchObject({ sessionId: mine.id, sttAudioMs: 2000, estimatedCostUsd: 0 });
    expect(file.usage![0]!.startedAt).toMatch(/^\d{4}-/);
    expect(text).not.toContain(theirs.id);
  });

  it('an empty account exports an empty list', async () => {
    const { app } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const file = (await (await send(app, 'GET', '/api/account/export', ana.cookie)).json()) as AccountExportFile;
    expect(file.sessions).toEqual([]);
  });

  it('a second concurrent export answers 429 with Retry-After: 5', async () => {
    const { app, repo } = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    await meeting(app, repo!, ana, T0);
    // A first export that is stalled in its writer holds the per-user slot.
    const accounts = app.context.accounts!;
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const slow = accounts.exportAccount(ana.user.id, async () => gate);
    const second = await send(app, 'GET', '/api/account/export', ana.cookie);
    expect(second.status).toBe(429);
    expect(second.headers.get('retry-after')).toBe('5');
    expect(await errorOf(second)).toMatchObject({ code: 'RATE_LIMITED', retryable: true });
    release();
    await slow;
    expect((await send(app, 'GET', '/api/account/export', ana.cookie)).status).toBe(200);
  });
});
