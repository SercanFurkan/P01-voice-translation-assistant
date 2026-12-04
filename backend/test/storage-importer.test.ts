import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { openDatabase } from '../src/db/database';
import { createLogger, silentLogger, type LogSink } from '../src/log';
import { SqliteMeetingRepository } from '../src/meetings/sqlite-repository';
import { DbSessionStore } from '../src/storage/db-session-store';
import { importLegacySessions } from '../src/storage/importer';
import { FileSessionStore } from '../src/storage/session-store';
import { seedUser } from './helpers/store-backends';
import { makeTmpDir } from './helpers/tmp';

const V1 = fileURLToPath(new URL('./fixtures/legacy-v1/', import.meta.url));
const V2 = fileURLToPath(new URL('./fixtures/legacy-v2/', import.meta.url));
const backendDir = fileURLToPath(new URL('..', import.meta.url));
const tsxCli = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));
const v1Ids = readdirSync(V1).sort();
const v2Ids = readdirSync(V2).sort();
const OWNED = 'bbbbbbbb-0000-4000-8000-000000000003';
const OWNER = 'user-fixture-1';

/** name -> sha256 for every file under `dir` (relative paths). */
function hashes(dir: string): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (d: string): void => {
    for (const name of readdirSync(d).sort()) {
      const p = join(d, name);
      if (statSync(p).isDirectory()) walk(p);
      else out[p.slice(dir.length)] = createHash('sha256').update(readFileSync(p)).digest('hex');
    }
  };
  walk(dir);
  return out;
}

function setup(opts: { v1?: boolean; v2?: boolean; owner?: boolean; sink?: LogSink } = {}) {
  const dataDir = makeTmpDir('p01-import-');
  mkdirSync(join(dataDir, 'sessions'), { recursive: true });
  if (opts.v1 !== false) for (const id of v1Ids) cpSync(join(V1, id), join(dataDir, 'sessions', id), { recursive: true });
  if (opts.v2 !== false) for (const id of v2Ids) cpSync(join(V2, id), join(dataDir, 'sessions', id), { recursive: true });
  const db = openDatabase(':memory:');
  if (opts.owner !== false) seedUser(db, OWNER);
  const log = opts.sink ? createLogger({ sink: opts.sink }) : silentLogger;
  const fileStore = new FileSessionStore(dataDir, silentLogger);
  const dbStore = new DbSessionStore(db, silentLogger);
  const run = () => importLegacySessions({ dataDir, fileStore, dbStore, db, log });
  return { dataDir, db, fileStore, dbStore, run };
}

describe('importLegacySessions', () => {
  it('imports every v1 and v2 fixture, then a second run imports nothing', async () => {
    const t = setup();
    const total = v1Ids.length + v2Ids.length;
    expect(await t.run()).toEqual({ imported: total, alreadyImported: 0, failed: 0, ownerMissing: 0 });
    expect(await t.run()).toEqual({ imported: 0, alreadyImported: total, failed: 0, ownerMissing: 0 });
    expect(Number(t.db.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n)).toBe(total);
    const layouts = t.db.prepare('SELECT layout, COUNT(*) AS n FROM legacy_imports GROUP BY layout ORDER BY layout').all();
    expect(layouts.map((r) => [r.layout, Number(r.n)])).toEqual([['v1', v1Ids.length], ['v2', v2Ids.length]]);
    expect(t.db.prepare('SELECT imported_from FROM sessions WHERE id = ?').get(v1Ids[0]!)!.imported_from).toBe('v1');
  });

  it('never writes the source folders (hashes unchanged, no new files)', async () => {
    const t = setup();
    const before = hashes(join(t.dataDir, 'sessions'));
    await t.run();
    await t.run();
    expect(hashes(join(t.dataDir, 'sessions'))).toEqual(before);
    expect(Object.keys(before).length).toBeGreaterThan(20);
  });

  it('imported sessions load toStrictEqual to what the file store serves for the same folder', async () => {
    const t = setup();
    await t.run();
    for (const id of [...v1Ids, ...v2Ids]) {
      const fromFiles = await t.fileStore.load(id);
      expect(fromFiles, id).not.toBeNull();
      expect(await t.dbStore.load(id), id).toStrictEqual(fromFiles);
    }
  });

  it('keeps ready notes, speakers, consent, owner, interrupted state and search docs of the v2 fixtures', async () => {
    const t = setup();
    await t.run();
    const ready = (await t.dbStore.load('bbbbbbbb-0000-4000-8000-000000000001'))!;
    expect(ready.finalNotes.map((n) => n.language)).toEqual(['tr', 'en']);
    expect(ready.speakers.map((s) => s.displayName)).toEqual(['Ayşe', null]);
    expect(ready.notesSpeakersRevision).toBeDefined();
    const interrupted = (await t.dbStore.load('bbbbbbbb-0000-4000-8000-000000000002'))!;
    expect(interrupted.state).toBe('failed');
    expect(interrupted.segments[1]!.translation).toMatchObject({ status: 'failed' });
    expect((await t.dbStore.load(OWNED))!.ownerId).toBe(OWNER);
    expect((await t.dbStore.load('bbbbbbbb-0000-4000-8000-000000000004'))!.consent).toMatchObject({ noticeVersion: 'v1' });
    const repo = new SqliteMeetingRepository(t.db);
    const hits = repo.search({ scope: { userId: null, includeOwnerless: true }, tokens: ['merhaba'], limit: 50, after: null });
    expect(hits.rows.length).toBeGreaterThan(0);
    expect(repo.sessionIdsOwnedBy(OWNER)).toEqual([OWNED]);
    // the owner's meeting is invisible to ownerless scope
    expect(repo.listSessions({ scope: { userId: null, includeOwnerless: true }, limit: 50, after: null, fromMs: null, toMs: null, language: null, loadedIds: new Set() }).items.map((i) => i.sessionId)).not.toContain(OWNED);
  });

  it('a corrupt folder is failed, never half imported, and retried on the next run', async () => {
    const t = setup({ v1: false });
    const bad = 'bbbbbbbb-0000-4000-8000-000000000002';
    const good = readFileSync(join(t.dataDir, 'sessions', bad, 'session.json'), 'utf8');
    writeFileSync(join(t.dataDir, 'sessions', bad, 'session.json'), '{ not json');
    expect(await t.run()).toMatchObject({ imported: 3, failed: 1 });
    expect(t.db.prepare('SELECT 1 AS x FROM sessions WHERE id = ?').get(bad)).toBeUndefined();
    expect(t.db.prepare('SELECT 1 AS x FROM legacy_imports WHERE session_id = ?').get(bad)).toBeUndefined();
    writeFileSync(join(t.dataDir, 'sessions', bad, 'session.json'), good);
    expect(await t.run()).toEqual({ imported: 1, alreadyImported: 3, failed: 0, ownerMissing: 0 });
  });

  it('an import that fails midway rolls the whole session back and the rest continues', async () => {
    const t = setup({ v1: false });
    // A late statement of importView (the legacy_imports insert) fails: everything before it must roll back.
    t.db.exec("CREATE TRIGGER fail_import BEFORE INSERT ON legacy_imports WHEN new.session_id = 'bbbbbbbb-0000-4000-8000-000000000001' BEGIN SELECT RAISE(ABORT, 'nope'); END");
    const report = await importLegacySessions({ dataDir: t.dataDir, fileStore: t.fileStore, dbStore: t.dbStore, db: t.db, log: silentLogger });
    expect(report).toMatchObject({ imported: 3, failed: 1 });
    for (const table of ['sessions', 'segments', 'notes', 'speakers', 'search_docs']) {
      const col = table === 'sessions' ? 'id' : 'session_id';
      expect(t.db.prepare(`SELECT 1 AS x FROM ${table} WHERE ${col} = ?`).get('bbbbbbbb-0000-4000-8000-000000000001'), table).toBeUndefined();
    }
  });

  it('an unknown owner is ownerMissing, not imported, and imports once the account exists', async () => {
    const t = setup({ owner: false });
    const total = v1Ids.length + v2Ids.length;
    expect(await t.run()).toEqual({ imported: total - 1, alreadyImported: 0, failed: 0, ownerMissing: 1 });
    expect(t.db.prepare('SELECT 1 AS x FROM sessions WHERE id = ?').get(OWNED)).toBeUndefined();
    seedUser(t.db, OWNER);
    expect(await t.run()).toEqual({ imported: 1, alreadyImported: total - 1, failed: 0, ownerMissing: 0 });
  });

  it('a missing sessions folder or an empty one gives zeros; foreign names are ignored', async () => {
    const t = setup({ v1: false, v2: false });
    mkdirSync(join(t.dataDir, 'sessions', 'not a session id'), { recursive: true });
    writeFileSync(join(t.dataDir, 'sessions', 'stray-file.txt'), 'x');
    expect(await t.run()).toEqual({ imported: 0, alreadyImported: 0, failed: 0, ownerMissing: 0 });
    const empty = makeTmpDir('p01-import-');
    const db = openDatabase(':memory:');
    const dbStore = new DbSessionStore(db, silentLogger);
    expect(await importLegacySessions({ dataDir: empty, fileStore: new FileSessionStore(empty, silentLogger), dbStore, db, log: silentLogger })).toEqual({
      imported: 0, alreadyImported: 0, failed: 0, ownerMissing: 0,
    });
  });

  it('does not re-import a deleted meeting (the legacy_imports row stays)', async () => {
    const t = setup({ v1: false });
    await t.run();
    new SqliteMeetingRepository(t.db).deleteSession('bbbbbbbb-0000-4000-8000-000000000001');
    expect(await t.run()).toMatchObject({ imported: 0, alreadyImported: 4 });
    expect(t.db.prepare('SELECT 1 AS x FROM sessions WHERE id = ?').get('bbbbbbbb-0000-4000-8000-000000000001')).toBeUndefined();
  });

  it('logs one info line with the counts and no meeting text or titles', async () => {
    const lines: string[] = [];
    const t = setup({ sink: (l) => lines.push(l) });
    await t.run();
    const info = lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((l) => l.level === 'info');
    expect(info).toHaveLength(1);
    expect(info[0]).toMatchObject({ msg: 'legacy import', imported: v1Ids.length + v2Ids.length, alreadyImported: 0, failed: 0, ownerMissing: 0 });
    expect(typeof info[0]!.durationMs).toBe('number');
    const text = lines.join('\n');
    for (const secret of ['Merhaba', 'Release planning', 'Sürüm planlaması']) expect(text).not.toContain(secret);
  });
});

describe('importLegacySessions: edge cases', () => {
  it('an empty ownerId is imported as ownerless, not failed', async () => {
    const t = setup({ v1: false });
    const path = join(t.dataDir, 'sessions', 'bbbbbbbb-0000-4000-8000-000000000004', 'session.json');
    const record = JSON.parse(readFileSync(path, 'utf8'));
    writeFileSync(path, JSON.stringify({ ...record, ownerId: '' }));
    expect(await t.run()).toEqual({ imported: 4, alreadyImported: 0, failed: 0, ownerMissing: 0 });
    expect(t.db.prepare('SELECT owner_id FROM sessions WHERE id = ?').get('bbbbbbbb-0000-4000-8000-000000000004')!.owner_id).toBeNull();
  });

  it('a folder another importer finished meanwhile counts as alreadyImported, not failed', async () => {
    const t = setup({ v1: false });
    const racing = 'bbbbbbbb-0000-4000-8000-000000000002';
    const real = t.dbStore.importView.bind(t.dbStore);
    const dbStore = {
      importView: (view: Parameters<typeof real>[0], layout: 'v1' | 'v2') => {
        if (view.sessionId === racing) {
          real(view, layout); // the concurrent process wins
          return real(view, layout); // our own insert then hits the primary key
        }
        return real(view, layout);
      },
    };
    const report = await importLegacySessions({ dataDir: t.dataDir, fileStore: t.fileStore, dbStore, db: t.db, log: silentLogger });
    expect(report).toEqual({ imported: 3, alreadyImported: 1, failed: 0, ownerMissing: 0 });
  });
});

describe('npm run data:import (CLI)', () => {
  it('prints the report line, exits 0, and a second run reports everything as already imported', async () => {
    const dataDir = makeTmpDir('p01-cli-');
    mkdirSync(join(dataDir, 'sessions'), { recursive: true });
    for (const id of v1Ids) cpSync(join(V1, id), join(dataDir, 'sessions', id), { recursive: true });
    const run = () =>
      new Promise<{ code: number | null; out: string }>((resolve) => {
        const child = spawn(process.execPath, [tsxCli, 'src/cli/data-import.ts'], {
          cwd: backendDir,
          env: { ...process.env, DATA_DIR: dataDir, DATABASE_PATH: join(dataDir, 'minuvo.db'), LOG_LEVEL: 'error' },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        child.stdout.on('data', (d) => (out += d.toString()));
        child.stderr.on('data', (d) => (out += d.toString()));
        child.on('exit', (code) => resolve({ code, out }));
      });
    const first = await run();
    expect(first.out).toContain(`Imported ${v1Ids.length}, already imported 0, failed 0, owner missing 0.`);
    expect(first.code).toBe(0);
    const second = await run();
    expect(second.out).toContain(`Imported 0, already imported ${v1Ids.length}, failed 0, owner missing 0.`);
    expect(existsSync(join(dataDir, 'minuvo.db'))).toBe(true);
  }, 30_000);

  it('exits 1 when a folder failed', async () => {
    const dataDir = makeTmpDir('p01-cli-');
    const dir = join(dataDir, 'sessions', 'cccccccc-0000-4000-8000-000000000001');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, 'session.json'), '{ broken');
    const code = await new Promise<number | null>((resolve) => {
      const child = spawn(process.execPath, [tsxCli, 'src/cli/data-import.ts'], {
        cwd: backendDir,
        env: { ...process.env, DATA_DIR: dataDir, DATABASE_PATH: join(dataDir, 'minuvo.db'), LOG_LEVEL: 'error' },
        stdio: 'ignore',
      });
      child.on('exit', resolve);
    });
    expect(code).toBe(1);
  }, 30_000);
});
