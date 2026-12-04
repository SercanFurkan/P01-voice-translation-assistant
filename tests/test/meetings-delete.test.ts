import { access, cp, mkdir, mkdtemp, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SearchResponse, SessionListResponse } from '@p01/shared';
import { expect, it } from 'vitest';
import { createLogger } from '../../backend/src/log';
import { api, boot, runMeeting, signup, startMeeting } from './meeting-harness';

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const V1 = 'bbbbbbbb-0000-4000-8000-000000000001';
const V2_A = 'cccccccc-0000-4000-8000-000000000001';
const V2_B = 'cccccccc-0000-4000-8000-000000000002';
const UNKNOWN = '99999999-0000-4000-8000-000000000009';

async function legacyDataDir() {
  const dataDir = await mkdtemp(join(tmpdir(), 'p01-delete-'));
  await mkdir(join(dataDir, 'sessions'), { recursive: true });
  await cp(join(FIXTURES, 'legacy-v1'), join(dataDir, 'sessions'), { recursive: true });
  await cp(join(FIXTURES, 'legacy-v2'), join(dataDir, 'sessions'), { recursive: true });
  return dataDir;
}
const exists = (path: string) => access(path).then(() => true, () => false);

it('deletes a meeting everywhere: rows, folder, search, list, downloads', async () => {
  const dataDir = await legacyDataDir();
  const { app } = await boot({ dataDir });
  const search = async (q: string) => ((await (await api(app, `/api/sessions/search?q=${encodeURIComponent(q)}`)).json()) as SearchResponse).items;
  expect((await search('İstanbul')).length).toBeGreaterThan(0);
  expect(await exists(join(dataDir, 'sessions', V2_A))).toBe(true);

  expect((await api(app, `/api/sessions/${V2_A}`, { method: 'DELETE' })).status).toBe(204);

  for (const path of ['', '/transcript?format=md', '/transcript?format=txt', '/notes', '/notes?format=md']) {
    expect((await api(app, `/api/sessions/${V2_A}${path}`)).status, path).toBe(404);
  }
  expect(await search('İstanbul')).toEqual([]);
  expect(await search('Bütçe dosyasını gönder')).toEqual([]);
  expect(await exists(join(dataDir, 'sessions', V2_A))).toBe(false);
  const list = (await (await api(app, '/api/sessions?limit=100')).json()) as SessionListResponse;
  expect(list.items.map((i) => i.sessionId)).not.toContain(V2_A);
  expect(list.items).toHaveLength(4);
  // The other legacy folders are untouched and still served.
  expect((await readdir(join(dataDir, 'sessions'))).sort()).toContain(V1);
  expect((await api(app, `/api/sessions/${V1}/transcript?format=md`)).status).toBe(200);
  // Deleting twice is a 404, not a crash.
  expect((await api(app, `/api/sessions/${V2_A}`, { method: 'DELETE' })).status).toBe(404);
  expect((await api(app, `/api/sessions/${UNKNOWN}`, { method: 'DELETE' })).status).toBe(404);
  expect((await api(app, '/api/sessions/not-an-id', { method: 'DELETE' })).status).toBe(404);
});

it('deletes a finished live-pipeline meeting and a late client cannot bring it back', async () => {
  const { app } = await boot();
  const { sessionId, client, started } = await runMeeting(app);
  expect((await api(app, `/api/sessions/${sessionId}`, { method: 'DELETE' })).status).toBe(204);
  expect((await api(app, `/api/sessions/${sessionId}`)).status).toBe(404);
  expect((await api(app, started.downloads.markdown)).status).toBe(404);
  // The old socket is still open: nothing it does may recreate the row.
  client.send({ type: 'ping', t: 1 });
  await client.waitFor('pong');
  await new Promise((resolve) => setTimeout(resolve, 200));
  expect((await api(app, `/api/sessions/${sessionId}`)).status).toBe(404);
  const list = (await (await api(app, '/api/sessions')).json()) as SessionListResponse;
  expect(list.items).toEqual([]);
  expect(((await (await api(app, '/api/sessions/search?q=Herkese')).json()) as SearchResponse).items).toEqual([]);
}, 20_000);

it('refuses to delete a running meeting with 409 and keeps it intact', async () => {
  const { app } = await boot();
  const { client, started } = await startMeeting(app);
  client.sendAudio(30);
  await client.waitFor('transcript.final');
  expect((await api(app, `/api/sessions/${started.sessionId}`, { method: 'DELETE' })).status).toBe(409);
  client.sendAudio(1);
  expect((await api(app, `/api/sessions/${started.sessionId}`)).status).toBe(200);
  client.send({ type: 'session.end' });
  await client.waitFor('session.ended');
  await client.waitFor('notes.status', ({ notes }) => notes.variants.every(({ status }) => status === 'ready'));
  expect((await api(app, `/api/sessions/${started.sessionId}`, { method: 'DELETE' })).status).toBe(204);
}, 20_000);

it('answers 404 for another user\'s meeting and keeps it; anonymous gets 401 when auth is required', async () => {
  const { app } = await boot({ env: { AUTH_REQUIRED: 'true' } });
  const ana = await signup(app, 'Ana', 'ana@example.com');
  const ben = await signup(app, 'Ben', 'ben@example.com');
  const { sessionId } = await runMeeting(app, { cookie: ana.cookie });
  expect((await api(app, `/api/sessions/${sessionId}`, { method: 'DELETE', cookie: ben.cookie })).status).toBe(404);
  expect((await api(app, `/api/sessions/${sessionId}`, { method: 'DELETE' })).status).toBe(401);
  expect((await api(app, `/api/sessions/${sessionId}`, { cookie: ana.cookie })).status).toBe(200);
  expect((await api(app, `/api/sessions/${sessionId}`, { method: 'DELETE', cookie: ana.cookie })).status).toBe(204);
}, 20_000);

it('rejects a delete from a foreign Origin', async () => {
  const { app } = await boot();
  const { sessionId } = await runMeeting(app);
  const response = await fetch(`${app.url}/api/sessions/${sessionId}`, { method: 'DELETE', headers: { Origin: 'https://evil.example' } });
  expect(response.status).toBe(403);
  expect((await api(app, `/api/sessions/${sessionId}`)).status).toBe(200);
}, 20_000);

it('retention deletes only meetings older than SESSION_RETENTION_DAYS, using the injected clock', async () => {
  const dataDir = await legacyDataDir();
  let now = Date.parse('2026-12-08T00:00:00Z');
  let fire: (() => void) | null = null;
  const lines: string[] = [];
  const clock = {
    now: () => now,
    setTimeout: (fn: () => void) => { fire = fn; return 1; },
    clearTimeout: () => { fire = null; },
  };
  const logger = createLogger({ level: 'info', sink: (line) => lines.push(line) });
  const { app } = await boot({ dataDir, env: { SESSION_RETENTION_DAYS: '10' }, meetingsClock: clock, logger });
  const live = (await runMeeting(app)).sessionId; // real "now" is not 10 days older than the fake one
  const listIds = async () => ((await (await api(app, '/api/sessions?limit=100')).json()) as SessionListResponse).items.map((i) => i.sessionId).sort();
  expect(fire).not.toBeNull();
  expect(await listIds()).toHaveLength(6);

  const runPass = async (expectedIds: string[]) => {
    const trigger = fire;
    expect(trigger).not.toBeNull();
    trigger!();
    await expect.poll(listIds, { timeout: 5000 }).toEqual(expectedIds.sort());
  };
  // cutoff 2026-11-28: the v1 folders (ended 2026-11-20 or never ended) go, the v2 ones and the new meeting stay.
  const all = await listIds();
  expect(all).toContain(V1);
  await runPass(all.filter((id) => !id.startsWith('bbbbbbbb')));
  expect(await exists(join(dataDir, 'sessions', V1))).toBe(false);
  expect(await exists(join(dataDir, 'sessions', V2_A))).toBe(true);

  // Ten days later (cutoff 2026-12-02T00:00): V2_A (ended 12-01) goes; V2_B (started 12-02T10) and the live-created one stay.
  now = Date.parse('2026-12-12T00:00:00Z');
  await expect.poll(() => fire !== null, { timeout: 5000 }).toBe(true);
  await runPass([V2_B, live]);
  expect(await exists(join(dataDir, 'sessions', V2_A))).toBe(false);
  expect(await exists(join(dataDir, 'sessions', V2_B))).toBe(true);
  expect(((await (await api(app, '/api/sessions/search?q=istanbul')).json()) as SearchResponse).items).toEqual([]);

  // Far future: everything that has ended goes.
  now = Date.parse('2027-06-01T00:00:00Z');
  await expect.poll(() => fire !== null, { timeout: 5000 }).toBe(true);
  await runPass([]);
  const runs = lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.msg === 'retention run');
  expect(runs.map((entry) => entry.deleted)).toEqual([3, 1, 2]);
}, 30_000);

it('retention never deletes a running meeting even when it is older than the cutoff', async () => {
  let fire: (() => void) | null = null;
  const lines: string[] = [];
  const clock = {
    now: () => Date.now() + 40 * 86_400_000,
    setTimeout: (fn: () => void) => { fire = fn; return 1; },
    clearTimeout: () => { fire = null; },
  };
  const { app } = await boot({ env: { SESSION_RETENTION_DAYS: '1' }, meetingsClock: clock, logger: createLogger({ level: 'info', sink: (l) => lines.push(l) }) });
  const { client, started } = await startMeeting(app);
  client.sendAudio(30);
  await client.waitFor('transcript.final');
  fire!();
  await expect.poll(() => lines.some((line) => line.includes('"retention run"')), { timeout: 5000 }).toBe(true);
  expect(JSON.parse(lines.find((line) => line.includes('"retention run"'))!)).toMatchObject({ deleted: 0, skippedLive: 1 });
  expect((await api(app, `/api/sessions/${started.sessionId}`)).status).toBe(200);
});
