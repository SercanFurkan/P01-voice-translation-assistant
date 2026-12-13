import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync, writeFileSync, copyFileSync, openSync, writeSync, closeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { BACKUP_NAME_RE, backupFileName, BackupError, pruneBackups, takeBackup, verifyDatabase } from '../src/db/backup';
import { migrate, readMigrations } from '../src/db/database';
import { openTestDatabase } from './helpers/store-backends';
import { makeTmpDir } from './helpers/tmp';

const BACKEND = resolve(__dirname, '..');
// tsx's JS entry run by this node: `node_modules/.bin/tsx` is a shell script that Windows cannot spawn directly.
const TSX_CLI = resolve(BACKEND, '..', 'node_modules', 'tsx', 'dist', 'cli.mjs');

function liveDb(dir: string): { db: DatabaseSync; path: string } {
  const path = join(dir, 'minuvo.db');
  const db = openTestDatabase(path);
  db.exec('PRAGMA journal_mode = WAL');
  db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run('u1', 'A', 'a@x.test', 'h', 1);
  return { db, path };
}
const addUser = (db: DatabaseSync, i: number): void => {
  db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(`u${i}`, 'A', `a${i}@x.test`, 'h', 1);
};

describe('backupFileName', () => {
  it('uses the UTC time and matches the pattern', () => {
    const name = backupFileName(new Date(Date.UTC(2026, 11, 4, 3, 5, 9)));
    expect(name).toBe('minuvo-20261204-030509Z.db');
    expect(BACKUP_NAME_RE.test(name)).toBe(true);
    expect(BACKUP_NAME_RE.test('minuvo-20261204-030509Z.db.tmp')).toBe(false);
  });
});

describe('takeBackup', () => {
  it('copies every committed row while a second connection keeps writing', () => {
    const dir = makeTmpDir('p01-bak-');
    const { db, path } = liveDb(dir);
    for (let i = 2; i <= 50; i++) addUser(db, i);
    db.exec('BEGIN'); // an open, uncommitted write transaction must not leak into the copy
    addUser(db, 999);
    db.exec('COMMIT'); // committed before the backup starts
    const second = new DatabaseSync(path);
    second.exec('PRAGMA busy_timeout = 2000');
    const r = takeBackup({ databasePath: path, backupDir: join(dir, 'backups'), keep: 5, now: () => new Date(Date.UTC(2026, 0, 1)) });
    second.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run('late', 'A', 'late@x.test', 'h', 1);
    second.close();
    expect(r.file.endsWith('minuvo-20260101-000000Z.db')).toBe(true);
    expect(r.schema).toBe(Math.max(...readMigrations().map((m) => m.version)));
    const copy = new DatabaseSync(r.file);
    expect(Number(copy.prepare('SELECT COUNT(*) AS n FROM users').get()!.n)).toBe(51);
    expect(copy.prepare("SELECT id FROM users WHERE id = 'late'").get()).toBeUndefined();
    copy.close();
    db.close();
    // Windows has no POSIX permission bits (chmod only toggles read-only and stat reports 0o666 or 0o444), so the
    // owner-only check exists on POSIX alone; on Windows the file must at least have stayed a normal writable file.
    if (process.platform !== 'win32') expect(statSync(r.file).mode & 0o777).toBe(0o600);
    else expect(statSync(r.file).mode & 0o777).toBe(0o666);
    expect(readdirSync(join(dir, 'backups'))).toEqual(['minuvo-20260101-000000Z.db']); // no leftover .tmp
  });

  it('keeps exactly BACKUP_KEEP newest matching files and never touches other files', () => {
    const dir = makeTmpDir('p01-bak-');
    const { db, path } = liveDb(dir);
    const out = join(dir, 'backups');
    for (let i = 0; i < 5; i++) takeBackup({ databasePath: path, backupDir: out, keep: 3, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, i)) });
    writeFileSync(join(out, 'notes.txt'), 'keep me');
    writeFileSync(join(out, 'minuvo-20200101-000000Z.db.tmp'), 'tmp');
    writeFileSync(join(out, 'other.db'), 'x');
    takeBackup({ databasePath: path, backupDir: out, keep: 3, now: () => new Date(Date.UTC(2026, 0, 1, 0, 0, 5)) });
    expect(readdirSync(out).sort()).toEqual([
      'minuvo-20200101-000000Z.db.tmp', 'minuvo-20260101-000003Z.db', 'minuvo-20260101-000004Z.db', 'minuvo-20260101-000005Z.db',
      'notes.txt', 'other.db',
    ]);
    db.close();
  });

  it('pruneBackups with a larger keep removes nothing', () => {
    const dir = makeTmpDir('p01-bak-');
    writeFileSync(join(dir, 'minuvo-20260101-000000Z.db'), 'x');
    expect(pruneBackups(dir, 14)).toEqual([]);
  });

  it('works on a database at the first schema version', () => {
    const dir = makeTmpDir('p01-bak-');
    const path = join(dir, 'old.db');
    const db = new DatabaseSync(path);
    migrate(db, readMigrations().filter((m) => m.version <= 1));
    db.close();
    const r = takeBackup({ databasePath: path, backupDir: join(dir, 'b'), keep: 2 });
    expect(r.schema).toBe(1);
    const v = verifyDatabase(r.file);
    expect(v.ok).toBe(true);
    expect(v.counts).toEqual({ users: 0 });
  });

  it('fails with a short reason for a missing database and creates nothing', () => {
    const dir = makeTmpDir('p01-bak-');
    expect(() => takeBackup({ databasePath: join(dir, 'nope.db'), backupDir: join(dir, 'b'), keep: 2 })).toThrow(BackupError);
    expect(existsSync(join(dir, 'b'))).toBe(false);
  });

  it('refuses a database that fails verification and leaves no temp file', () => {
    const dir = makeTmpDir('p01-bak-');
    const path = join(dir, 'x.db');
    const db = new DatabaseSync(path);
    db.exec('CREATE TABLE t (a)'); // no schema_migrations table
    db.close();
    expect(() => takeBackup({ databasePath: path, backupDir: join(dir, 'b'), keep: 2 })).toThrow(/verification failed/);
    expect(readdirSync(join(dir, 'b'))).toEqual([]);
  });
});

describe('verifyDatabase', () => {
  it('passes a sound database and reports the counts', () => {
    const dir = makeTmpDir('p01-bak-');
    const { db, path } = liveDb(dir);
    db.close();
    const v = verifyDatabase(path);
    expect(v).toMatchObject({ ok: true, problems: [], counts: { users: 1, sessions: 0, segments: 0, usage_sessions: 0 } });
  });

  it('fails a corrupted copy', () => {
    const dir = makeTmpDir('p01-bak-');
    const { db, path } = liveDb(dir);
    db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
    db.close();
    const bad = join(dir, 'bad.db');
    copyFileSync(path, bad);
    const fd = openSync(bad, 'r+');
    writeSync(fd, Buffer.alloc(4096, 0xff), 0, 4096, 4096 * 2); // smash a page in the middle
    closeSync(fd);
    expect(verifyDatabase(bad).ok).toBe(false);
  });

  it('does not create a missing file and reports it', () => {
    const dir = makeTmpDir('p01-bak-');
    const f = join(dir, 'missing.db');
    const v = verifyDatabase(f);
    expect(v).toMatchObject({ ok: false, problems: ['file not found'] });
    expect(existsSync(f)).toBe(false);
  });

  it('fails a file that is not a database and never throws', () => {
    const dir = makeTmpDir('p01-bak-');
    const f = join(dir, 'junk.db');
    writeFileSync(f, 'this is not sqlite'.repeat(500));
    const v = verifyDatabase(f);
    expect(v.ok).toBe(false);
    expect(v.problems.join(' ')).not.toContain('this is not');
  });
});

describe('CLIs', () => {
  const run = (script: string, args: string[], env: Record<string, string>) =>
    spawnSync(process.execPath, [TSX_CLI, join(BACKEND, 'src', 'cli', script), ...args], {
      cwd: BACKEND, encoding: 'utf8', env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env }, timeout: 60_000,
    });

  it('db:backup prints one ok line and exits 0; db:verify agrees', () => {
    const dir = makeTmpDir('p01-bak-');
    const { db, path } = liveDb(dir);
    db.close();
    const r = run('db-backup.ts', [], { DATABASE_PATH: path, BACKUP_DIR: join(dir, 'bk'), BACKUP_KEEP: '2', MOCK_MODE: 'true' });
    expect(r.status).toBe(0);
    expect(r.stdout.trim()).toMatch(/^backup ok \S+minuvo-\d{8}-\d{6}Z\.db \d+ schema=\d+ \d+ms$/);
    const file = r.stdout.trim().split(' ')[2]!;
    const v = run('db-verify.ts', [file], {});
    expect(v.status).toBe(0);
    expect(v.stdout.trim()).toMatch(/^verify ok schema=\d+ users=1/);
    expect(v.stdout).not.toContain('a@x.test');
  });

  it('db:backup exits 1 with "backup failed" for a missing database; db:verify exits 1 on a corrupt file and 2 without args', () => {
    const dir = makeTmpDir('p01-bak-');
    const r = run('db-backup.ts', [], { DATABASE_PATH: join(dir, 'missing.db'), BACKUP_DIR: join(dir, 'bk'), MOCK_MODE: 'true' });
    expect(r.status).toBe(1);
    expect(r.stderr.trim()).toBe('backup failed database file not found');
    const junk = join(dir, 'j.db');
    writeFileSync(junk, 'garbage'.repeat(1000));
    expect(run('db-verify.ts', [junk], {}).status).toBe(1);
    expect(run('db-verify.ts', [], {}).status).toBe(2);
    expect(run('db-verify.ts', [join(dir, 'nope.db')], {}).status).toBe(1);
    expect(existsSync(join(dir, 'nope.db'))).toBe(false);
  });
});
