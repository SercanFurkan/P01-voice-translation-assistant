import { createHash } from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { SessionListResponse } from '@p01/shared';
import { expect, it } from 'vitest';
import { createLogger } from '../../backend/src/log';
import { api, boot, getJson, request } from './meeting-harness';

const FIXTURES = fileURLToPath(new URL('../fixtures/', import.meta.url));
const V1 = ['bbbbbbbb-0000-4000-8000-000000000001', 'bbbbbbbb-0000-4000-8000-000000000002', 'bbbbbbbb-0000-4000-8000-000000000003'];
const V2 = ['cccccccc-0000-4000-8000-000000000001', 'cccccccc-0000-4000-8000-000000000002'];
const ALL = [...V1, ...V2];

/** A fresh DATA_DIR holding a copy of every legacy fixture folder (v1 and v2). */
async function legacyDataDir() {
  const dataDir = await mkdtemp(join(tmpdir(), 'p01-import-'));
  await mkdir(join(dataDir, 'sessions'), { recursive: true });
  await cp(join(FIXTURES, 'legacy-v1'), join(dataDir, 'sessions'), { recursive: true });
  await cp(join(FIXTURES, 'legacy-v2'), join(dataDir, 'sessions'), { recursive: true });
  return dataDir;
}

/** relative path → sha256 of every file under DATA_DIR/sessions. */
async function hashSessions(dataDir: string) {
  const out: Record<string, string> = {};
  const root = join(dataDir, 'sessions');
  for (const entry of await readdir(root, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    out[path.slice(root.length + 1)] = createHash('sha256').update(await readFile(path)).digest('hex');
  }
  return out;
}

function capture() {
  const lines: string[] = [];
  const logger = createLogger({ level: 'info', sink: (line) => lines.push(line) });
  const imports = () => lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((entry) => entry.msg === 'legacy import');
  return { logger, imports };
}

/** Every answer a client can download for a session: transcript md/txt and notes md (null when 404). */
async function answers(app: Awaited<ReturnType<typeof boot>>['app'], id: string) {
  const get = async (path: string) => {
    const response = await request(app, path);
    return response.status === 200 ? await response.text() : response.status;
  };
  return {
    info: await getJson<Record<string, unknown>>(app, `/api/sessions/${id}`),
    markdown: await get(`/api/sessions/${id}/transcript?format=md`),
    text: await get(`/api/sessions/${id}/transcript?format=txt`),
    notes: await get(`/api/sessions/${id}/notes?format=md`),
    notesJson: await getJson<Record<string, unknown>>(app, `/api/sessions/${id}/notes`),
  };
}

it('imports every v1 and v2 fixture, serves the same bytes as the files backend, and a restart imports nothing', async () => {
  const dbDir = await legacyDataDir();
  const filesDir = await legacyDataDir();
  const before = await hashSessions(dbDir);
  expect(Object.keys(before).length).toBeGreaterThanOrEqual(13);

  const files = await boot({ dataDir: filesDir, env: { STORAGE_BACKEND: 'files' } });
  const expected = Object.fromEntries(await Promise.all(ALL.map(async (id) => [id, await answers(files.app, id)] as const)));

  const first = capture();
  const db = await boot({ dataDir: dbDir, logger: first.logger });
  expect(first.imports()).toHaveLength(1);
  expect(first.imports()[0]).toMatchObject({ imported: ALL.length, alreadyImported: 0, failed: 0, ownerMissing: 0 });

  const served: Record<string, Awaited<ReturnType<typeof answers>>> = {};
  for (const id of ALL) {
    const got = (served[id] = await answers(db.app, id));
    expect(got.markdown, `${id} transcript.md`).toBe(expected[id]!.markdown);
    expect(got.text, `${id} transcript.txt`).toBe(expected[id]!.text);
    expect(got.notes, `${id} notes.md`).toBe(expected[id]!.notes);
    expect(got.notesJson, `${id} notes json`).toStrictEqual(expected[id]!.notesJson);
    // The db backend adds the display title (ARCHITECTURE 20.8); everything else is identical.
    const { title, ...info } = got.info;
    expect(info, `${id} info`).toStrictEqual(expected[id]!.info);
    expect(typeof title === 'string' || title === null || title === undefined).toBe(true);
  }
  // The v2 fixture with ready notes really has them; the interrupted one is served as failed.
  expect(expected[V2[0]!]!.notes).toContain('# Bütçe toplantısı');
  expect(expected[V2[1]!]!.info).toMatchObject({ state: 'failed' });
  expect(expected[V1[0]!]!.markdown).toContain('Merhaba, herkese günaydın.');

  // The list sees all imported meetings (no owner: visible while AUTH_REQUIRED=false).
  const list = await getJson<SessionListResponse>(db.app, '/api/sessions?limit=100');
  expect(list.items.map((item) => item.sessionId).sort()).toEqual([...ALL].sort());

  expect(await hashSessions(dbDir)).toEqual(before);

  // Restart on the same DATA_DIR: nothing is imported twice, folders stay byte-identical.
  await db.app.close();
  const second = capture();
  const again = await boot({ dataDir: dbDir, logger: second.logger });
  expect(second.imports()).toHaveLength(1);
  expect(second.imports()[0]).toMatchObject({ imported: 0, alreadyImported: ALL.length, failed: 0 });
  const relist = await getJson<SessionListResponse>(again.app, '/api/sessions?limit=100');
  expect(relist.items).toHaveLength(ALL.length);
  expect(await answers(again.app, V2[0]!)).toStrictEqual(served[V2[0]!]);
  expect(await hashSessions(dbDir)).toEqual(before);
}, 30_000);

it('does not resurrect an imported meeting after it was deleted and the app restarted', async () => {
  const dataDir = await legacyDataDir();
  const first = await boot({ dataDir });
  expect((await api(first.app, `/api/sessions/${V2[0]}`, { method: 'DELETE' })).status).toBe(204);
  await first.app.close();
  const log = capture();
  const second = await boot({ dataDir, logger: log.logger });
  expect(log.imports()[0]).toMatchObject({ imported: 0 });
  expect((await request(second.app, `/api/sessions/${V2[0]}`)).status).toBe(404);
});
