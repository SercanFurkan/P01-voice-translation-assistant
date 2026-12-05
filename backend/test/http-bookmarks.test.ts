import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, Bookmark, BookmarkResponse, BookmarksResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { signup, type Account } from './helpers/auth';
import { createFakeServices } from './helpers/fake-services';
import { FakeStt } from './helpers/fakes';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

interface Reply {
  status: number;
  json: unknown;
  text: string;
}

function send(app: RunningApp, method: string, path: string, opts: { headers?: Record<string, string>; body?: string } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(`${app.url}${path}`, { method, headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode ?? 0, json, text });
      });
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

const H = (account?: Account, extra: Record<string, string> = {}) => ({ 'Content-Type': 'application/json', ...(account ? { cookie: account.cookie } : {}), ...extra });
const body = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
const base = (id: string) => `/api/sessions/${id}/bookmarks`;
const list = (app: RunningApp, id: string, a?: Account) => send(app, 'GET', base(id), { headers: a ? { cookie: a.cookie } : {} });
const post = (app: RunningApp, id: string, a: Account | undefined, payload: unknown, headers = H(a)) => send(app, 'POST', base(id), { headers, body: body(payload) });
const patch = (app: RunningApp, id: string, bid: string, a: Account | undefined, payload: unknown, headers = H(a)) => send(app, 'PATCH', `${base(id)}/${bid}`, { headers, body: body(payload) });
const del = (app: RunningApp, id: string, bid: string, a?: Account, headers: Record<string, string> = {}) =>
  send(app, 'DELETE', `${base(id)}/${bid}`, { headers: { ...(a ? { cookie: a.cookie } : {}), ...headers } });
const code = (r: Reply) => (r.json as ApiErrorResponse).error.code;
const bookmarkOf = (r: Reply) => (r.json as BookmarkResponse).bookmark;
const UNKNOWN = '00000000-0000-4000-8000-000000000000';

async function boot() {
  const clock = { now: Date.parse('2026-11-20T14:10:00.000Z') };
  const app = await startTestApp({ MOCK_MODE: 'true', AUTH_REQUIRED: 'true' }, createFakeServices({ stt: new FakeStt() }), { bookmarksNow: () => clock.now });
  apps.push(app);
  const ana = await signup(app.url, 'Ana', 'ana@example.com');
  const ben = await signup(app.url, 'Ben', 'ben@example.com');
  return { app, ana, ben, clock };
}

/** A running meeting of `account` with `audioMs` of audio received. */
async function running(app: RunningApp, account: Account, audioMs = 20_000) {
  const c = await TestClient.connect(app.url, { headers: { cookie: account.cookie } });
  clients.push(c);
  c.send(startMessage({}, 3));
  const started = await c.waitFor('session.started');
  c.sendAudioMs(audioMs);
  c.send({ type: 'ping', t: 1 });
  await c.waitFor('pong');
  return { c, id: started.sessionId };
}

async function ended(app: RunningApp, account: Account) {
  const m = await running(app, account, 3000);
  m.c.send({ type: 'session.end' });
  await m.c.waitFor('session.ended');
  return m;
}

describe('bookmark REST: life cycle on a running meeting', () => {
  it('POST creates (201), a repeated clientId answers 200 with the same bookmark, GET lists by time, PATCH and DELETE work', async () => {
    const { app, ana, clock } = await boot();
    const { id } = await running(app, ana);
    const made = await post(app, id, ana, { clientId: 'one', atMs: 9000, note: ' Ask  finance ' });
    expect(made.status).toBe(201);
    expect(bookmarkOf(made)).toMatchObject({ sessionId: id, clientId: 'one', atMs: 9000, note: 'Ask finance', segmentIds: [] });
    const again = await post(app, id, ana, { clientId: 'one', atMs: 1, note: 'ignored' });
    expect(again.status).toBe(200);
    expect(bookmarkOf(again)).toEqual(bookmarkOf(made));

    clock.now += 1000;
    const earlier = await post(app, id, ana, { atMs: 2000 }); // no clientId: the server makes one
    expect(earlier.status).toBe(201);
    expect(bookmarkOf(earlier).clientId).toMatch(/^rest-[0-9a-f]{32}$/);
    expect(((await list(app, id, ana)).json as BookmarksResponse).bookmarks.map((b) => b.atMs)).toEqual([2000, 9000]);

    const changed = await patch(app, id, bookmarkOf(made).id, ana, { note: null, atMs: 12_000 });
    expect(changed.status).toBe(200);
    expect(bookmarkOf(changed)).toMatchObject({ id: bookmarkOf(made).id, note: null, atMs: 12_000 });
    expect((await del(app, id, bookmarkOf(made).id, ana)).status).toBe(204);
    expect((await del(app, id, bookmarkOf(made).id, ana)).status).toBe(404);
    expect(((await list(app, id, ana)).json as BookmarksResponse).bookmarks).toHaveLength(1);
  });

  it('without atMs the default is the audio received minus 5 s', async () => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana, 20_000);
    expect(bookmarkOf(await post(app, id, ana, { clientId: 'd' })).atMs).toBe(15_000);
  });

  it('a bookmark made over REST is pushed to the connected client as moment.added; so is a change', async () => {
    const { app, ana, clock } = await boot();
    const { c, id } = await running(app, ana);
    const made = bookmarkOf(await post(app, id, ana, { clientId: 'p', atMs: 4000, note: 'x' }));
    const pushed = await c.waitFor('moment.added', (m) => m.moment.id === made.id);
    expect(pushed.moment).toEqual(made);
    clock.now += 1000;
    await patch(app, id, made.id, ana, { note: 'y' });
    expect((await c.waitFor('moment.added', (m) => m.moment.note === 'y')).moment.id).toBe(made.id);
  });

  it('at most one new bookmark per second (429, retryable), then it works again', async () => {
    const { app, ana, clock } = await boot();
    const { id } = await running(app, ana);
    expect((await post(app, id, ana, { clientId: 'a', atMs: 1000 })).status).toBe(201);
    const limited = await post(app, id, ana, { clientId: 'b', atMs: 2000 });
    expect(limited.status).toBe(429);
    expect(code(limited)).toBe('RATE_LIMITED');
    expect((limited.json as ApiErrorResponse).error.retryable).toBe(true);
    expect((await post(app, id, ana, { clientId: 'a', atMs: 1000 })).status).toBe(200); // a repeat is never limited
    clock.now += 1000;
    expect((await post(app, id, ana, { clientId: 'b', atMs: 2000 })).status).toBe(201);
  });

  it('at most 100 bookmarks per meeting (429, not retryable)', async () => {
    const { app, ana, clock } = await boot();
    const { id } = await running(app, ana);
    for (let i = 0; i < 100; i++) {
      clock.now += 1000;
      expect((await post(app, id, ana, { clientId: `c${i}`, atMs: i })).status).toBe(201);
    }
    clock.now += 1000;
    const over = await post(app, id, ana, { clientId: 'over', atMs: 5 });
    expect(over.status).toBe(429);
    expect((over.json as ApiErrorResponse).error.retryable).toBe(false);
    expect(((await list(app, id, ana)).json as BookmarksResponse).bookmarks).toHaveLength(100);
  });

  it('atMs later than the audio received is 400', async () => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana, 10_000);
    expect((await post(app, id, ana, { clientId: 'a', atMs: 10_001 })).status).toBe(400);
    expect((await post(app, id, ana, { clientId: 'a', atMs: 10_000 })).status).toBe(201);
    expect((await patch(app, id, bookmarkOf(await post(app, id, ana, { clientId: 'a' })).id, ana, { atMs: 10_001 })).status).toBe(400);
  });
});

describe('bookmark REST: after the meeting', () => {
  it('atMs is required and limited by the duration; PATCH and DELETE keep working', async () => {
    const { app, ana } = await boot();
    const { id } = await ended(app, ana);
    const missing = await post(app, id, ana, { clientId: 'a' });
    expect(missing.status).toBe(400);
    expect(code(missing)).toBe('INVALID_MESSAGE');
    expect((await post(app, id, ana, { clientId: 'a', atMs: 10_000_000 })).status).toBe(400);
    const made = await post(app, id, ana, { clientId: 'a', atMs: 0, note: 'after' });
    expect(made.status).toBe(201);
    expect(bookmarkOf(await patch(app, id, bookmarkOf(made).id, ana, { note: 'edited' })).note).toBe('edited');
    expect((await del(app, id, bookmarkOf(made).id, ana)).status).toBe(204);
  });
});

describe('bookmark REST: access and validation', () => {
  it('401 without a login, on every route', async () => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana);
    const b = bookmarkOf(await post(app, id, ana, { clientId: 'a', atMs: 1000 }));
    for (const r of [await list(app, id), await post(app, id, undefined, { clientId: 'x' }), await patch(app, id, b.id, undefined, { note: 'x' }), await del(app, id, b.id)]) {
      expect(r.status).toBe(401);
    }
  });

  it("another user gets the same 404 as for an unknown meeting, on every route, and nothing changes", async () => {
    const { app, ana, ben } = await boot();
    const { id } = await running(app, ana);
    const b = bookmarkOf(await post(app, id, ana, { clientId: 'a', atMs: 1000, note: 'mine' }));
    const unknown = await list(app, UNKNOWN, ben);
    for (const r of [await list(app, id, ben), await post(app, id, ben, { clientId: 'x', atMs: 1 }), await patch(app, id, b.id, ben, { note: 'hacked' }), await del(app, id, b.id, ben)]) {
      expect(r.status).toBe(404);
      expect(code(r)).toBe('NOT_FOUND');
      expect(r.text).toBe(unknown.text);
    }
    const mine = (await list(app, id, ana)).json as BookmarksResponse;
    expect(mine.bookmarks).toEqual([b]);
  });

  it('an unknown or malformed bookmark id is 404', async () => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana);
    for (const bid of [UNKNOWN, 'nope', '../x']) {
      expect((await patch(app, id, bid, ana, { note: 'x' })).status).toBe(404);
      expect((await del(app, id, bid, ana)).status).toBe(404);
    }
  });

  it.each([
    ['not JSON', 'nope'],
    ['an array', '[]'],
    ['an unknown field', { clientId: 'a', extra: 1 }],
    ['an empty clientId', { clientId: '' }],
    ['a clientId with a space', { clientId: 'a b' }],
    ['a 65 character clientId', { clientId: 'x'.repeat(65) }],
    ['a negative atMs', { atMs: -1 }],
    ['a fractional atMs', { atMs: 1.5 }],
    ['a string atMs', { atMs: '5' }],
    ['a note over 200 characters', { note: 'n'.repeat(201) }],
    ['a note with a control character', { note: 'a\u0007b' }],
    ['a non-string note', { note: 5 }],
  ])('POST: 400 for %s', async (_name, payload) => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana);
    const r = await post(app, id, ana, payload);
    expect(r.status).toBe(400);
    expect(code(r)).toBe('INVALID_MESSAGE');
    expect(((await list(app, id, ana)).json as BookmarksResponse).bookmarks).toEqual([]);
  });

  it.each([
    ['an empty body object', {}],
    ['an unknown field', { note: 'x', clientId: 'y' }],
    ['a negative atMs', { atMs: -1 }],
    ['a long note', { note: 'n'.repeat(201) }],
    ['a non-string note', { note: 5 }],
  ])('PATCH: 400 for %s, the bookmark is unchanged', async (_name, payload) => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana);
    const b = bookmarkOf(await post(app, id, ana, { clientId: 'a', atMs: 1000, note: 'keep' }));
    expect((await patch(app, id, b.id, ana, payload)).status).toBe(400);
    expect(((await list(app, id, ana)).json as BookmarksResponse).bookmarks).toEqual([b]);
  });

  it('error messages never echo the note', async () => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana);
    const r = await post(app, id, ana, { clientId: 'a', note: 'secret-note\u0007' });
    expect(r.status).toBe(400);
    expect(r.text).not.toContain('secret');
  });

  it('mutating routes: 415 wrong content type, 413 over 4 KB, 403 foreign Origin', async () => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana);
    const b = bookmarkOf(await post(app, id, ana, { clientId: 'a', atMs: 1000 }));
    const text = { cookie: ana.cookie, 'Content-Type': 'text/plain' };
    expect((await post(app, id, ana, '{}', text)).status).toBe(415);
    expect((await patch(app, id, b.id, ana, '{}', text)).status).toBe(415);
    const huge = JSON.stringify({ clientId: 'big', note: 'x'.repeat(5000) });
    expect((await post(app, id, ana, huge)).status).toBe(413);
    expect((await patch(app, id, b.id, ana, huge)).status).toBe(413);
    const evil = H(ana, { Origin: 'https://evil.example' });
    expect((await post(app, id, ana, { clientId: 'e', atMs: 1 }, evil)).status).toBe(403);
    expect((await patch(app, id, b.id, ana, { note: 'x' }, evil)).status).toBe(403);
    expect((await del(app, id, b.id, ana, { Origin: 'https://evil.example' })).status).toBe(403);
    expect(((await list(app, id, ana)).json as BookmarksResponse).bookmarks).toEqual([b as Bookmark]);
  });

  it('the Origin check comes before any lookup: a foreign Origin gets 403 for unknown meetings and bookmarks too, never a 404', async () => {
    const { app, ana } = await boot();
    const { id } = await running(app, ana);
    const unknown = '99999999-9999-4999-8999-999999999999';
    const evil = H(ana, { Origin: 'https://evil.example' });
    expect((await post(app, unknown, ana, { clientId: 'e', atMs: 1 }, evil)).status).toBe(403);
    expect((await patch(app, id, unknown, ana, { note: 'x' }, evil)).status).toBe(403);
    expect((await del(app, id, unknown, ana, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await del(app, unknown, unknown, ana, { Origin: 'https://evil.example' })).status).toBe(403);
  });
});
