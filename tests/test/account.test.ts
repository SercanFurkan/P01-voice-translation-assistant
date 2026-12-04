import { once } from 'node:events';
import type { AccountExportFile, ErrorMessage, ExtensionTokenResponse, SearchResponse, SessionListResponse } from '@p01/shared';
import { WS_PATH } from '@p01/shared';
import { expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { api, boot, runMeeting, signup, startMeeting } from './meeting-harness';

const WEB = 'http://127.0.0.1:5173';
const EXT = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop';
const ENV = { AUTH_REQUIRED: 'true', ALLOWED_ORIGINS: `${WEB},${EXT}` };

async function setup() {
  const { app } = await boot({ env: ENV });
  const ana = await signup(app, 'Ana', 'ana@example.com');
  const ben = await signup(app, 'Ben', 'ben@example.com');
  return { app, ana, ben };
}

/** Opens an extension-origin socket, sends `auth` and resolves with the first reply (or null after a quiet period). */
async function extensionAuth(app: { url: string }, token: string): Promise<ErrorMessage | null> {
  const socket = new WebSocket(app.url.replace(/^http/, 'ws') + WS_PATH, { origin: EXT });
  await once(socket, 'open');
  const reply = new Promise<ErrorMessage | null>((resolve) => {
    socket.on('message', (data) => resolve(JSON.parse(data.toString()) as ErrorMessage));
    socket.on('close', () => resolve(null));
    setTimeout(() => resolve(null), 700);
  });
  socket.send(JSON.stringify({ type: 'auth', token }));
  const message = await reply;
  socket.terminate();
  return message;
}

it('rejects account deletion with a wrong password (403), without a login (401) and with a bad body (400)', async () => {
  const { app, ana } = await setup();
  const del = (body: unknown, cookie?: string) => api(app, '/api/account', { method: 'DELETE', body, ...(cookie ? { cookie } : {}) });
  expect((await del({ password: 'wrong-password' }, ana.cookie)).status).toBe(403);
  expect((await del({ password: ana.password })).status).toBe(401);
  for (const body of [{}, { password: '' }, { password: 5 }, { password: 'x', extra: 1 }, { password: 'x'.repeat(1025) }]) {
    expect((await del(body, ana.cookie)).status, JSON.stringify(body).slice(0, 30)).toBe(400);
  }
  // Still alive.
  expect((await api(app, '/api/auth/me', { cookie: ana.cookie })).status).toBe(200);
});

it('refuses with 409 while the account has a running meeting', async () => {
  const { app, ana } = await setup();
  const { client } = await startMeeting(app, undefined, { cookie: ana.cookie });
  client.sendAudio(30);
  await client.waitFor('transcript.final');
  expect((await api(app, '/api/account', { method: 'DELETE', body: { password: ana.password }, cookie: ana.cookie })).status).toBe(409);
  expect((await api(app, '/api/auth/me', { cookie: ana.cookie })).status).toBe(200);
}, 20_000);

it('deletes the account: 204, login fails, cookie and extension token die, meetings are gone, others are intact', async () => {
  const { app, ana, ben } = await setup();
  const anaMeetings = [(await runMeeting(app, { cookie: ana.cookie })).sessionId, (await runMeeting(app, { cookie: ana.cookie })).sessionId];
  const benMeeting = (await runMeeting(app, { cookie: ben.cookie })).sessionId;
  const token = (await (await api(app, '/api/extension/token', { method: 'POST', cookie: ana.cookie })).json() as ExtensionTokenResponse).token;
  expect(await extensionAuth(app, token)).toBeNull(); // valid token: no error reply

  const response = await api(app, '/api/account', { method: 'DELETE', body: { password: ana.password }, cookie: ana.cookie });
  expect(response.status).toBe(204);
  expect(response.headers.get('set-cookie') ?? '').toMatch(/minuvo_session=;|Max-Age=0|Expires=/i);

  const login = await api(app, '/api/auth/login', { method: 'POST', body: { email: ana.email, password: ana.password } });
  expect(login.status).toBe(401);
  expect((await api(app, '/api/auth/me', { cookie: ana.cookie })).status).toBe(401);
  expect((await api(app, '/api/sessions', { cookie: ana.cookie })).status).toBe(401);
  const rejected = await extensionAuth(app, token);
  expect(rejected?.type).toBe('error');
  expect(rejected?.fatal).toBe(true);

  // Ben logs in again and sees exactly his own meeting; Ana's rows, search docs and downloads are gone.
  const benList = (await (await api(app, '/api/sessions', { cookie: ben.cookie })).json()) as SessionListResponse;
  expect(benList.items.map((i) => i.sessionId)).toEqual([benMeeting]);
  for (const id of anaMeetings) expect((await api(app, `/api/sessions/${id}`, { cookie: ben.cookie })).status).toBe(404);
  const hits = (await (await api(app, '/api/sessions/search?q=Herkese', { cookie: ben.cookie })).json()) as SearchResponse;
  expect([...new Set(hits.items.map((hit) => hit.sessionId))]).toEqual([benMeeting]);
  expect((await api(app, `/api/sessions/${benMeeting}/transcript?format=md`, { cookie: ben.cookie })).status).toBe(200);
  // The email can be registered again, as a fresh account without the old meetings.
  const again = await signup(app, 'Ana 2', 'ana@example.com');
  expect(((await (await api(app, '/api/sessions', { cookie: again.cookie })).json()) as SessionListResponse).items).toEqual([]);
}, 40_000);

it('exports the account data as a JSON attachment with only that user\'s meetings', async () => {
  const { app, ana, ben } = await setup();
  const first = await runMeeting(app, { cookie: ana.cookie, sentences: 2 });
  const second = await runMeeting(app, { cookie: ana.cookie });
  const benMeeting = (await runMeeting(app, { cookie: ben.cookie })).sessionId;
  await api(app, `/api/sessions/${first.sessionId}`, { method: 'PATCH', body: { title: 'Ana planı' }, cookie: ana.cookie });

  const response = await api(app, '/api/account/export', { cookie: ana.cookie });
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe('application/json; charset=utf-8');
  expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename="minuvo-export-\d{4}-\d{2}-\d{2}\.json"$/);
  const raw = await response.text();
  const file = JSON.parse(raw) as AccountExportFile;
  expect(file).toMatchObject({ schemaVersion: 1, account: { id: ana.user.id, name: 'Ana', email: 'ana@example.com' } });
  expect(file.sessions.map((s) => s.sessionId)).toEqual([first.sessionId, second.sessionId]); // oldest first
  expect(file.sessions[0]).toMatchObject({ title: 'Ana planı', customTitle: true, state: 'ended', endReason: 'user' });
  expect(file.sessions[0]!.segments.map((s) => s.text)).toEqual(first.texts);
  expect(file.sessions[0]!.segments[0]!.translation).toMatchObject({ status: 'done', text: `[en] ${first.texts[0]}` });
  expect(file.sessions[0]!.finalNotes).toHaveLength(1);
  expect(file.sessions[1]).toMatchObject({ title: 'Mock notes', customTitle: false }); // display title, as in the list
  // Nothing of other users or credentials leaks.
  expect(raw).not.toContain(benMeeting);
  expect(raw).not.toContain('ben@example.com');
  expect(raw).not.toMatch(/passwordHash|password_hash|"salt"|sessionToken/i);
  expect(raw).not.toContain(ana.password);

  expect((await api(app, '/api/account/export')).status).toBe(401);
  const token = (await (await api(app, '/api/extension/token', { method: 'POST', cookie: ana.cookie })).json() as ExtensionTokenResponse).token;
  expect((await api(app, '/api/account/export', { bearer: token })).status).toBe(401); // cookie users only
  const benFile = (await (await api(app, '/api/account/export', { cookie: ben.cookie })).json()) as AccountExportFile;
  expect(benFile.sessions.map((s) => s.sessionId)).toEqual([benMeeting]);
}, 40_000);
