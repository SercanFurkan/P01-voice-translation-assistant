import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { ApiErrorResponse, SearchResponse, SessionInfoResponse, SessionListResponse, SessionTitleResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startApp } from '../src/app';
import { createLogger, silentLogger } from '../src/log';
import { makeTmpDir } from './helpers/tmp';
import { signup, type Account } from './helpers/auth';
import { CapturingSink } from './helpers/fakes';
import { FakeMeetingRepository } from './helpers/fake-meeting-repository';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const DAY = 86_400_000;
const T0 = Date.UTC(2026, 2, 1);

async function boot(env: Record<string, string> = {}, repo: FakeMeetingRepository | null = new FakeMeetingRepository()) {
  const full = { MOCK_MODE: 'true', ...env };
  const app = await startApp({
    env: { PORT: '0', HOST: '127.0.0.1', DATA_DIR: makeTmpDir('p01-data-'), STORAGE_BACKEND: 'files', ...full },
    services: createSpeechServices(full),
    logger: silentLogger,
    ...(repo ? { meetingRepository: repo } : {}),
  });
  apps.push(app);
  return app;
}

const api = (app: RunningApp, path: string, init: RequestInit = {}, cookie?: string) =>
  fetch(`${app.url}${path}`, { ...init, headers: { ...(cookie ? { Cookie: cookie } : {}), ...(init.headers as Record<string, string> | undefined) } });
const patch = (app: RunningApp, sid: string, body: unknown, cookie?: string, headers: Record<string, string> = {}) =>
  api(app, `/api/sessions/${sid}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body) }, cookie);
const errorOf = async (res: Response) => ((await res.json()) as ApiErrorResponse).error;

/** A real, ended meeting (so access checks and the folder exist), mirrored into the fake repository. */
async function meeting(app: RunningApp, repo: FakeMeetingRepository, owner: Account | null, startedAtMs = T0) {
  const session = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink(), owner?.user.id ?? null);
  await session.end('user');
  await session.settled();
  repo.add({ sessionId: session.id, ownerId: owner?.user.id ?? null, startedAtMs, endedAtMs: startedAtMs + 1000 });
  return session.id;
}

describe('GET /api/sessions', () => {
  it('lists newest first with the SessionListResponse shape and pages with cursors', async () => {
    const repo = new FakeMeetingRepository();
    for (let i = 1; i <= 3; i++) repo.add({ sessionId: id(i), startedAtMs: T0 + i * 1000, notesTitle: `T${i}` });
    const app = await boot({}, repo);
    const p1 = (await (await api(app, '/api/sessions?limit=2')).json()) as SessionListResponse;
    expect(p1.items.map((i) => i.sessionId)).toEqual([id(3), id(2)]);
    expect(p1.items[0]).toMatchObject({ title: 'T3', customTitle: false, state: 'ended', sourceLanguage: 'tr' });
    expect(p1.nextCursor).toEqual(expect.any(String));
    repo.add({ sessionId: id(9), startedAtMs: T0 + 9000 }); // inserted between pages
    const p2 = (await (await api(app, `/api/sessions?limit=2&cursor=${p1.nextCursor}`)).json()) as SessionListResponse;
    expect(p2.items.map((i) => i.sessionId)).toEqual([id(1)]);
    expect(p2.nextCursor).toBeNull();
  });

  it('applies from/to/language filters and reports the live state of in-memory sessions', async () => {
    const repo = new FakeMeetingRepository()
      .add({ sessionId: id(1), startedAtMs: T0, sourceLanguage: 'de', targetLanguage: 'tr' })
      .add({ sessionId: id(2), startedAtMs: T0 + DAY, sourceLanguage: 'tr', targetLanguage: 'en' })
      .add({ sessionId: id(3), startedAtMs: T0 + 2 * DAY, sourceLanguage: 'tr', targetLanguage: 'en' });
    const app = await boot({}, repo);
    const ids = async (q: string) => ((await (await api(app, `/api/sessions?${q}`)).json()) as SessionListResponse).items.map((i) => i.sessionId);
    expect(await ids('from=2026-03-02')).toEqual([id(3), id(2)]);
    expect(await ids('from=2026-03-02&to=2026-03-02')).toEqual([id(2)]);
    expect(await ids('language=de')).toEqual([id(1)]);
    expect(await ids('language=tr')).toEqual([id(3), id(2), id(1)]);

    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    repo.add({ sessionId, startedAtMs: T0 + 5 * DAY, state: 'detached', endedAtMs: null });
    const live = ((await (await api(app, '/api/sessions?limit=1')).json()) as SessionListResponse).items[0]!;
    expect(live).toMatchObject({ sessionId, state: 'active' });
  });

  it.each([
    'limit=0', 'limit=101', 'limit=x', 'from=nope', 'to=2026-02-30', 'from=2026-03-02&to=2026-03-01', 'language=xx', 'cursor=garbage',
    'limit=1&limit=2', 'language=tr&language=en',
  ])('400 INVALID_MESSAGE for %s', async (q) => {
    const app = await boot();
    const res = await api(app, `/api/sessions?${q}`);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('INVALID_MESSAGE');
  });

  it('a cursor of other filters is rejected', async () => {
    const repo = new FakeMeetingRepository().add({ sessionId: id(1), startedAtMs: 1 }).add({ sessionId: id(2), startedAtMs: 2 });
    const app = await boot({}, repo);
    const p1 = (await (await api(app, '/api/sessions?limit=1')).json()) as SessionListResponse;
    expect((await api(app, `/api/sessions?limit=1&language=tr&cursor=${p1.nextCursor}`)).status).toBe(400);
  });

  it('is owner scoped; ownerless meetings only with AUTH_REQUIRED=false', async () => {
    const repo = new FakeMeetingRepository();
    repo.add({ sessionId: id(1), ownerId: 'x', startedAtMs: 1 });
    for (const authRequired of ['true', 'false']) {
      const app = await boot({ AUTH_REQUIRED: authRequired }, repo);
      const ana = await signup(app.url, 'Ana', 'ana@example.com');
      const ben = await signup(app.url, 'Ben', 'ben@example.com');
      repo.add({ sessionId: id(2), ownerId: ana.user.id, startedAtMs: 2 });
      repo.add({ sessionId: id(3), ownerId: ben.user.id, startedAtMs: 3 });
      repo.add({ sessionId: id(4), ownerId: null, startedAtMs: 4 });
      const list = async (cookie?: string) => ((await (await api(app, '/api/sessions', {}, cookie)).json()) as SessionListResponse).items.map((i) => i.sessionId);
      expect(await list(ana.cookie)).toEqual(authRequired === 'true' ? [id(2)] : [id(4), id(2)]);
      expect(await list(ben.cookie)).toEqual(authRequired === 'true' ? [id(3)] : [id(4), id(3)]);
      if (authRequired === 'false') expect(await list()).toEqual([id(4)]);
    }
  });

  it('401 UNAUTHENTICATED without a login when AUTH_REQUIRED=true', async () => {
    const app = await boot({ AUTH_REQUIRED: 'true' });
    for (const path of ['/api/sessions', '/api/sessions/search?q=abc']) {
      const res = await api(app, path);
      expect(res.status).toBe(401);
      expect((await errorOf(res)).code).toBe('UNAUTHENTICATED');
    }
  });

  it('503 without a repository (STORAGE_BACKEND=files), for list, search and PATCH', async () => {
    const app = await boot({ STORAGE_BACKEND: 'files' }, null);
    for (const path of ['/api/sessions', '/api/sessions/search?q=abc']) {
      const res = await api(app, path);
      expect(res.status).toBe(503);
      expect(await errorOf(res)).toMatchObject({ code: 'INTERNAL_ERROR', retryable: false, message: 'Past meetings need STORAGE_BACKEND=db.' });
    }
  });
});

describe('GET /api/sessions/search', () => {
  const seed = () =>
    new FakeMeetingRepository().add({
      sessionId: id(1),
      startedAtMs: T0,
      notesTitle: 'Plan',
      docs: [
        { kind: 'segment', text: "Toplantı İstanbul'da yapılacak", segmentId: 'seg-000001', startMs: 1200, language: 'tr' },
        { kind: 'translation', text: 'The meeting will be held in Istanbul', segmentId: 'seg-000001', startMs: 1200, language: 'en' },
        { kind: 'notes', text: 'Istanbul trip', notesField: 'keyPoint', language: 'en' },
      ],
    });

  it('returns hits with snippet and highlights; Turkish folding both ways', async () => {
    const app = await boot({}, seed());
    for (const q of ['istanbul', encodeURIComponent('İSTANBUL')]) {
      const body = (await (await api(app, `/api/sessions/search?q=${q}`)).json()) as SearchResponse;
      expect(body.items.map((h) => h.kind)).toEqual(['segment', 'translation', 'notes']);
      expect(body.items[0]).toMatchObject({
        sessionId: id(1), sessionTitle: 'Plan', segmentId: 'seg-000001', startMs: 1200, language: 'tr', notesField: null,
        snippet: "Toplantı İstanbul'da yapılacak", highlights: [[9, 17]],
      });
      expect(body.items[2]).toMatchObject({ notesField: 'keyPoint', segmentId: null });
      expect(body.nextCursor).toBeNull();
    }
  });

  it('is not swallowed by /api/sessions/:id, and pages by cursor', async () => {
    const app = await boot({}, seed());
    const p1 = (await (await api(app, '/api/sessions/search?q=istanbul&limit=2')).json()) as SearchResponse;
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).not.toBeNull();
    const p2 = (await (await api(app, `/api/sessions/search?q=istanbul&limit=2&cursor=${p1.nextCursor}`)).json()) as SearchResponse;
    expect(p2.items.map((h) => h.kind)).toEqual(['notes']);
    expect(p2.nextCursor).toBeNull();
    // a cursor is only valid for the same query
    expect((await api(app, `/api/sessions/search?q=ankara&cursor=${p1.nextCursor}`)).status).toBe(400);
  });

  it('no hits: empty list', async () => {
    const app = await boot({}, seed());
    expect(await (await api(app, '/api/sessions/search?q=zzzz')).json()).toEqual({ items: [], nextCursor: null });
  });

  it.each(['', 'q=', 'q=a', 'q=%20%20', `q=${'x'.repeat(201)}`, 'q=abc&limit=0', 'q=abc&limit=51', 'q=abc&q=def', 'q=abc&cursor=zzz'])('400 for %j', async (q) => {
    const app = await boot();
    const res = await api(app, `/api/sessions/search?${q}`);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).message).not.toContain('xxxxxxxx');
  });

  it("never finds another user's text", async () => {
    const repo = new FakeMeetingRepository().add({ sessionId: id(1), ownerId: 'someone-else', startedAtMs: 1, docs: [{ kind: 'segment', text: 'gizli plan', segmentId: 's' }] });
    const app = await boot({ AUTH_REQUIRED: 'true' }, repo);
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    expect(((await (await api(app, '/api/sessions/search?q=gizli', {}, ana.cookie)).json()) as SearchResponse).items).toEqual([]);
  });
});

describe('PATCH /api/sessions/:id', () => {
  it('sets, trims, clears and no-ops', async () => {
    const repo = new FakeMeetingRepository();
    const app = await boot({}, repo);
    const sid = await meeting(app, repo, null);
    let res = await patch(app, sid, { title: '  Q3   planı ' });
    expect(res.status).toBe(200);
    expect((await res.json()) as SessionTitleResponse).toEqual({ sessionId: sid, title: 'Q3 planı', customTitle: true });
    const calls = repo.calls.filter((c) => c === 'setTitle').length;
    res = await patch(app, sid, { title: 'Q3 planı' });
    expect(res.status).toBe(200);
    expect(repo.calls.filter((c) => c === 'setTitle').length).toBe(calls); // same value: no write
    const hit = (await (await api(app, '/api/sessions/search?q=plan%C4%B1')).json()) as SearchResponse;
    expect(hit.items[0]).toMatchObject({ kind: 'title' });
    res = await patch(app, sid, { title: null });
    expect((await res.json()) as SessionTitleResponse).toEqual({ sessionId: sid, title: null, customTitle: false });
    const info = (await (await api(app, `/api/sessions/${sid}`)).json()) as SessionInfoResponse;
    expect(info.title).toBeNull();
  });

  it('GET /api/sessions/:id has title in db mode only', async () => {
    const repo = new FakeMeetingRepository();
    const app = await boot({}, repo);
    const sid = await meeting(app, repo, null);
    repo.setTitle(sid, 'Başlık');
    expect(((await (await api(app, `/api/sessions/${sid}`)).json()) as SessionInfoResponse).title).toBe('Başlık');
    const files = await boot({ STORAGE_BACKEND: 'files' }, null);
    const c = await TestClient.connect(files.url);
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    expect(await (await api(files, `/api/sessions/${sessionId}`)).json()).not.toHaveProperty('title');
  });

  it.each([
    [{ title: '' }], [{ title: '   ' }], [{ title: 'a\nb' }], [{ title: 'x'.repeat(121) }], [{ title: 5 }], [{}], [{ title: 'ok', extra: 1 }], [[]], ['"str"'], ['{bad'],
  ])('400 for %j', async (body) => {
    const repo = new FakeMeetingRepository();
    const app = await boot({}, repo);
    const sid = await meeting(app, repo, null);
    const res = await patch(app, sid, body);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('INVALID_MESSAGE');
  });

  it('415, 413 and 403 (foreign origin)', async () => {
    const repo = new FakeMeetingRepository();
    const app = await boot({}, repo);
    const sid = await meeting(app, repo, null);
    expect((await patch(app, sid, '{"title":"a"}', undefined, { 'Content-Type': 'text/plain' })).status).toBe(415);
    expect((await patch(app, sid, { title: 'a'.repeat(5000) })).status).toBe(413);
    expect((await patch(app, sid, { title: 'a' }, undefined, { Origin: 'https://evil.example' })).status).toBe(403);
  });

  it('404 for unknown, malformed and foreign sessions; 401 when anonymous with AUTH_REQUIRED=true', async () => {
    const repo = new FakeMeetingRepository();
    const app = await boot({ AUTH_REQUIRED: 'true' }, repo);
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const sid = await meeting(app, repo, ana);
    expect((await patch(app, sid, { title: 'a' })).status).toBe(401);
    expect((await patch(app, sid, { title: 'a' }, ben.cookie)).status).toBe(404);
    expect((await patch(app, id(99), { title: 'a' }, ana.cookie)).status).toBe(404);
    expect((await patch(app, 'nope', { title: 'a' }, ana.cookie)).status).toBe(404);
    expect((await patch(app, sid, { title: 'a' }, ana.cookie)).status).toBe(200);
  });

  it('503 in files mode', async () => {
    const app = await boot({ STORAGE_BACKEND: 'files' }, null);
    const session = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink());
    await session.end('user');
    expect((await patch(app, session.id, { title: 'a' })).status).toBe(503);
  });
});

describe('DELETE /api/sessions/:id', () => {
  const del = (app: RunningApp, sid: string, cookie?: string, headers: Record<string, string> = {}) => api(app, `/api/sessions/${sid}`, { method: 'DELETE', headers }, cookie);

  it('204, then 404 everywhere; folder and rows are gone; a repeat is 404', async () => {
    const repo = new FakeMeetingRepository();
    const app = await boot({}, repo);
    const sid = await meeting(app, repo, null);
    const folder = join(app.config.dataDir, 'sessions', sid);
    expect(existsSync(folder)).toBe(true);
    const res = await del(app, sid);
    expect(res.status).toBe(204);
    expect(await res.text()).toBe('');
    expect(existsSync(folder)).toBe(false);
    expect(repo.has(sid)).toBe(false);
    expect((await api(app, `/api/sessions/${sid}`)).status).toBe(404);
    expect((await api(app, `/api/sessions/${sid}/transcript`)).status).toBe(404);
    expect((await del(app, sid)).status).toBe(404);
  });

  it('409 INVALID_STATE for a live meeting, nothing deleted', async () => {
    const repo = new FakeMeetingRepository();
    const app = await boot({}, repo);
    const c = await TestClient.connect(app.url);
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    repo.add({ sessionId, startedAtMs: T0, state: 'active', endedAtMs: null });
    const res = await del(app, sessionId);
    expect(res.status).toBe(409);
    expect(await errorOf(res)).toMatchObject({ code: 'INVALID_STATE', message: 'End the meeting before deleting it.' });
    expect(repo.has(sessionId)).toBe(true);
    expect((await api(app, `/api/sessions/${sessionId}`)).status).toBe(200);
  });

  it('403 for a foreign Origin; 401 anonymous; 404 for another user', async () => {
    const repo = new FakeMeetingRepository();
    const app = await boot({ AUTH_REQUIRED: 'true' }, repo);
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const sid = await meeting(app, repo, ana);
    expect((await del(app, sid, ana.cookie, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await del(app, sid)).status).toBe(401);
    expect((await del(app, sid, ben.cookie)).status).toBe(404);
    expect(repo.has(sid)).toBe(true);
    expect((await del(app, sid, ana.cookie)).status).toBe(204);
  });

  it('works in files mode (no repository)', async () => {
    const app = await boot({ STORAGE_BACKEND: 'files' }, null);
    const session = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink());
    await session.end('user');
    await session.settled();
    expect((await del(app, session.id)).status).toBe(204);
    expect((await api(app, `/api/sessions/${session.id}`)).status).toBe(404);
  });

  it('500 retryable when the folder cannot be removed; the meeting stays and a retry works', async () => {
    const repo = new FakeMeetingRepository();
    const app = await boot({}, repo);
    const sid = await meeting(app, repo, null);
    const real = app.context.meetingDeletion;
    const failing = Object.create(real) as typeof real;
    let fail = true;
    failing.deleteSession = async (...args) => {
      if (fail) throw new Error('disk');
      return real.deleteSession(...args);
    };
    (app.context as { meetingDeletion: typeof real }).meetingDeletion = failing;
    const res = await del(app, sid);
    expect(res.status).toBe(500);
    expect(await errorOf(res)).toMatchObject({ code: 'INTERNAL_ERROR', retryable: true });
    fail = false;
    expect((await del(app, sid)).status).toBe(204);
  });
});


describe('with the database backend (real repository)', () => {
  async function bootDb(env: Record<string, string> = {}) {
    const full = { MOCK_MODE: 'true', ...env };
    const app = await startApp({
      env: { PORT: '0', HOST: '127.0.0.1', DATA_DIR: makeTmpDir('p01-data-'), ...full },
      services: createSpeechServices(full),
      logger: silentLogger,
    });
    apps.push(app);
    return app;
  }

  async function runMeeting(app: RunningApp, cookie?: string) {
    const c = await TestClient.connect(app.url, cookie ? { headers: { Cookie: cookie } } : {});
    clients.push(c);
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    c.sendAudioMs(6000);
    await c.waitFor('translation.final', (m) => m.segmentId === 'seg-000002');
    return { c, id: sessionId };
  }

  it('list, search, rename and delete a real meeting; nothing is written to the sessions folder', async () => {
    const app = await bootDb();
    expect(app.context.meetings).not.toBeNull();
    const { c, id: sid } = await runMeeting(app);

    // live: listed with the in-memory state
    let list = (await (await api(app, '/api/sessions')).json()) as SessionListResponse;
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({ sessionId: sid, state: 'active', title: null, customTitle: false, segmentCount: 2 });
    expect((await api(app, `/api/sessions/${sid}`).then((r) => r.json())) as SessionInfoResponse).toMatchObject({ title: null });
    // a running meeting cannot be deleted
    expect((await api(app, `/api/sessions/${sid}`, { method: 'DELETE' })).status).toBe(409);

    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    list = (await (await api(app, '/api/sessions')).json()) as SessionListResponse;
    expect(list.items[0]!.state).toBe('ended');

    // search finds a word of the transcript regardless of case
    const view = await app.context.store.load(sid);
    const word = view!.segments[0]!.text.split(/[^\p{L}\p{N}]+/u).find((w) => [...w].length >= 3)!;
    const found = (await (await api(app, `/api/sessions/search?q=${encodeURIComponent(word.toUpperCase())}`)).json()) as SearchResponse;
    expect(found.items.length).toBeGreaterThan(0);
    // order inside a meeting: notes items first, then transcript order
    const seg = found.items.find((h) => h.kind === 'segment');
    expect(seg).toMatchObject({ sessionId: sid, segmentId: 'seg-000001' });
    expect(seg!.highlights.length).toBeGreaterThan(0);

    // rename: title appears in list, info and search
    const renamed = await patch(app, sid, { title: 'İstanbul planlama' });
    expect(await renamed.json()).toEqual({ sessionId: sid, title: 'İstanbul planlama', customTitle: true });
    list = (await (await api(app, '/api/sessions')).json()) as SessionListResponse;
    expect(list.items[0]).toMatchObject({ title: 'İstanbul planlama', customTitle: true });
    expect(((await (await api(app, `/api/sessions/${sid}`)).json()) as SessionInfoResponse).title).toBe('İstanbul planlama');
    const byTitle = (await (await api(app, '/api/sessions/search?q=ISTANBUL')).json()) as SearchResponse;
    expect(byTitle.items[0]).toMatchObject({ kind: 'title', sessionTitle: 'İstanbul planlama', segmentId: null });
    expect(byTitle.items[0]!.highlights).toEqual([[0, 8]]);

    expect(existsSync(join(app.config.dataDir, 'sessions', sid))).toBe(false); // db mode writes no folder

    const del = await api(app, `/api/sessions/${sid}`, { method: 'DELETE' });
    expect(del.status).toBe(204);
    expect((await api(app, `/api/sessions/${sid}`)).status).toBe(404);
    expect(((await (await api(app, '/api/sessions')).json()) as SessionListResponse).items).toEqual([]);
    expect(((await (await api(app, '/api/sessions/search?q=ISTANBUL')).json()) as SearchResponse).items).toEqual([]);
    expect((await api(app, `/api/sessions/${sid}`, { method: 'DELETE' })).status).toBe(404);
  });

  it('is owner scoped end to end', async () => {
    const app = await bootDb({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const { id: sid, c } = await runMeeting(app, ana.cookie);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    const ids = async (acc: Account) => ((await (await api(app, '/api/sessions', {}, acc.cookie)).json()) as SessionListResponse).items.map((i) => i.sessionId);
    expect(await ids(ana)).toEqual([sid]);
    expect(await ids(ben)).toEqual([]);
    expect((await patch(app, sid, { title: 'x1' }, ben.cookie)).status).toBe(404);
    expect((await api(app, `/api/sessions/${sid}`, { method: 'DELETE' }, ben.cookie)).status).toBe(404);
    expect((await api(app, `/api/sessions/${sid}`, { method: 'DELETE' }, ana.cookie)).status).toBe(204);
  });

  it('account delete and export work on the real repository', async () => {
    const app = await bootDb({ AUTH_REQUIRED: 'true' });
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const { id: sid, c } = await runMeeting(app, ana.cookie);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    const file = (await (await api(app, '/api/account/export', {}, ana.cookie)).json()) as { sessions: Array<{ sessionId: string; segments: unknown[] }> };
    expect(file.sessions.map((s) => s.sessionId)).toEqual([sid]);
    expect(file.sessions[0]!.segments).toHaveLength(2);
    const res = await api(app, '/api/account', { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ password: 'password-123' }) }, ana.cookie);
    expect(res.status).toBe(204);
    expect(app.context.meetings!.sessionIdsOwnedBy(ana.user.id)).toEqual([]);
    expect(await app.context.store.load(sid)).toBeNull();
  });
});

describe('a failing repository never leaks meeting text into the logs', () => {
  class Throwing extends FakeMeetingRepository {
    private boom(): never {
      throw Object.assign(new SyntaxError('Unexpected token in {"text":"Gizli toplanti metni zorlu-sorgu"}'), { code: 'ERR_SQLITE_ERROR' });
    }
    override listSessions(): never { return this.boom(); }
    override search(): never { return this.boom(); }
    override getMeta(): never { return this.boom(); }
    override setTitle(): never { return this.boom(); }
    override sessionIdsOwnedBy(): never { return this.boom(); }
  }

  it('list, search, rename, GET /:id and account export answer a generic 500 and log only errName/errCode', async () => {
    const lines: string[] = [];
    const full = { MOCK_MODE: 'true', AUTH_REQUIRED: 'true' };
    const repo = new Throwing();
    const app = await startApp({
      env: { PORT: '0', HOST: '127.0.0.1', DATA_DIR: makeTmpDir('p01-data-'), STORAGE_BACKEND: 'files', ...full },
      services: createSpeechServices(full),
      logger: createLogger({ level: 'debug', sink: (l) => lines.push(l) }),
      meetingRepository: repo,
    });
    apps.push(app);
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const session = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'] }, new CapturingSink(), ana.user.id);
    await session.end('user');
    await session.settled();

    const responses = [
      await api(app, '/api/sessions', {}, ana.cookie),
      await api(app, '/api/sessions/search?q=zorlu-sorgu', {}, ana.cookie),
      await patch(app, session.id, { title: 'Yeni baslik' }, ana.cookie),
      await api(app, `/api/sessions/${session.id}`, {}, ana.cookie),
      await api(app, '/api/account/export', {}, ana.cookie),
    ];
    for (const res of responses) {
      expect(res.status).toBe(500);
      expect(await errorOf(res)).toMatchObject({ code: 'INTERNAL_ERROR', message: expect.not.stringContaining('Gizli') });
    }
    const log = lines.join('\n');
    expect(log).not.toContain('Gizli');
    expect(log).not.toContain('zorlu');
    expect(log).not.toContain('Yeni baslik');
    const failures = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.msg === 'meeting repository call failed');
    expect(failures.length).toBeGreaterThanOrEqual(4);
    expect(failures[0]).toMatchObject({ errName: 'SyntaxError', errCode: 'ERR_SQLITE_ERROR' });
    expect(lines.some((l) => l.includes('account export failed') && l.includes('SyntaxError'))).toBe(true);
  });
});
