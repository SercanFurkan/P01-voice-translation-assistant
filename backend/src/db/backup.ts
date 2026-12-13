import { chmodSync, closeSync, existsSync, fsyncSync, mkdirSync, openSync, readdirSync, renameSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

/** Backup file names: minuvo-YYYYMMDD-HHMMSSZ.db (UTC, sorts chronologically). */
export const BACKUP_NAME_RE = /^minuvo-\d{8}-\d{6}Z\.db$/;

export class BackupError extends Error {
  constructor(reason: string) {
    super(reason);
    this.name = 'BackupError';
  }
}

export function backupFileName(date: Date): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `minuvo-${p(date.getUTCFullYear(), 4)}${p(date.getUTCMonth() + 1)}${p(date.getUTCDate())}-${p(date.getUTCHours())}${p(date.getUTCMinutes())}${p(date.getUTCSeconds())}Z.db`;
}

export interface VerifyResult {
  ok: boolean;
  /** Highest applied migration, null when schema_migrations is missing or empty. */
  schema: number | null;
  /** Row counts of users, sessions, segments, usage_sessions (tables missing in older schemas are omitted). */
  counts: Record<string, number>;
  /** Short reasons, never data. */
  problems: string[];
}

const COUNT_TABLES = ['users', 'sessions', 'segments', 'usage_sessions'] as const;

/**
 * Checks a database file: integrity_check, foreign_key_check, FTS integrity-check (when the index exists), schema
 * version and row counts. Never throws: any failure is reported as a problem.
 */
export function verifyDatabase(path: string): VerifyResult {
  const result: VerifyResult = { ok: false, schema: null, counts: {}, problems: [] };
  if (!existsSync(path)) {
    result.problems.push('file not found');
    return result;
  }
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(path);
    const integrity = db.prepare('PRAGMA integrity_check').all().map((r) => String(Object.values(r)[0]));
    if (integrity.length !== 1 || integrity[0] !== 'ok') result.problems.push('integrity_check failed');
    if (db.prepare('PRAGMA foreign_key_check').all().length > 0) result.problems.push('foreign_key_check failed');
    const tables = new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => String(r.name)));
    if (tables.has('schema_migrations')) {
      const v = db.prepare('SELECT MAX(version) AS v FROM schema_migrations').get()?.v;
      result.schema = v === null || v === undefined ? null : Number(v);
    }
    if (result.schema === null) result.problems.push('schema_migrations missing or empty');
    if (tables.has('search_fts')) {
      try {
        db.exec("INSERT INTO search_fts(search_fts, rank) VALUES('integrity-check', 1)");
      } catch {
        result.problems.push('fts integrity-check failed');
      }
    }
    for (const t of COUNT_TABLES) {
      if (tables.has(t)) result.counts[t] = Number(db.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get()!.n);
    }
  } catch {
    result.problems.push('database cannot be opened or read');
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
  result.ok = result.problems.length === 0;
  return result;
}

export interface BackupOptions {
  databasePath: string;
  backupDir: string;
  keep: number;
  now?: () => Date;
  busyTimeoutMs?: number;
}

export interface BackupResult {
  file: string;
  bytes: number;
  schema: number | null;
  ms: number;
}

/** Keeps the newest `keep` files named like a backup; every other file (including *.tmp) is left alone. */
export function pruneBackups(dir: string, keep: number): string[] {
  const names = readdirSync(dir).filter((n) => BACKUP_NAME_RE.test(n)).sort().reverse();
  const removed = names.slice(keep);
  for (const n of removed) rmSync(join(dir, n), { force: true });
  return removed;
}

/**
 * VACUUM INTO a temp file (a consistent snapshot; WAL lets the server keep writing), verify it, rename, chmod 600,
 * prune. Works on a database of any schema version: no migrations are run.
 */
export function takeBackup(options: BackupOptions): BackupResult {
  const started = Date.now();
  const { databasePath, backupDir } = options;
  if (!existsSync(databasePath)) throw new BackupError('database file not found');
  mkdirSync(backupDir, { recursive: true, mode: 0o700 });
  const name = backupFileName((options.now ?? (() => new Date()))());
  const finalPath = join(backupDir, name);
  const tmpPath = `${finalPath}.tmp`;
  if (existsSync(finalPath)) throw new BackupError('backup file for this second already exists');
  rmSync(tmpPath, { force: true });

  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(databasePath);
    db.exec(`PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000))}`);
    db.prepare('VACUUM INTO ?').run(tmpPath);
  } catch {
    rmSync(tmpPath, { force: true });
    throw new BackupError('snapshot failed');
  } finally {
    try {
      db?.close();
    } catch {
      /* ignore */
    }
  }
  const verified = verifyDatabase(tmpPath);
  if (!verified.ok) {
    rmSync(tmpPath, { force: true });
    throw new BackupError(`verification failed (${verified.problems.join(', ')})`);
  }
  // 'r+', not 'r': Windows flushes (FlushFileBuffers) only through a handle with write access; 'r' fails with EPERM.
  const fd = openSync(tmpPath, 'r+');
  try {
    fsyncSync(fd); // the bytes are on disk before the name appears
  } finally {
    closeSync(fd);
  }
  renameSync(tmpPath, finalPath);
  chmodSync(finalPath, 0o600);
  pruneBackups(backupDir, options.keep);
  return { file: finalPath, bytes: statSync(finalPath).size, schema: verified.schema, ms: Date.now() - started };
}
