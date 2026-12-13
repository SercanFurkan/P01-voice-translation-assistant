import { join } from 'node:path';
import type { Database } from '../../src/db/database';
import { openDatabase } from '../../src/db/database';
import { silentLogger, type Logger } from '../../src/log';
import { DbSessionStore } from '../../src/storage/db-session-store';
import { FileSessionStore, type SessionStore, type StoreHooks } from '../../src/storage/session-store';
import { closeBeforeCleanup, makeTmpDir } from './tmp';

export type BackendName = 'files' | 'db';

export interface StoreHandle {
  name: BackendName;
  store: SessionStore;
  /** A second store over the same data ("after a restart"). */
  reopen(hooks?: StoreHooks): SessionStore;
  root: string;
  /** Database of the db backend. */
  db: Database | null;
}

/**
 * `openDatabase` on a test file, closed again before the temp folders are removed (Windows cannot delete an open
 * database or its -wal/-shm files). Closing it earlier in the test is fine.
 */
export function openTestDatabase(path: string): Database {
  const db = openDatabase(path);
  closeBeforeCleanup(() => {
    try {
      db.close();
    } catch (err) {
      if ((err as { code?: string }).code !== 'ERR_INVALID_STATE') throw err; // already closed by the test
    }
  });
  return db;
}

/** Every store implementation; backend-neutral tests run through `describe.each(BACKENDS)`. */
export const BACKENDS: readonly BackendName[] = ['files', 'db'];

export function openBackend(name: BackendName, opts: { hooks?: StoreHooks; log?: Logger; root?: string } = {}): StoreHandle {
  const root = opts.root ?? makeTmpDir('p01-store-');
  const log = opts.log ?? silentLogger;
  if (name === 'files') {
    return {
      name,
      root,
      db: null,
      store: new FileSessionStore(root, log, opts.hooks),
      reopen: (hooks) => new FileSessionStore(root, log, hooks),
    };
  }
  const db = openTestDatabase(join(root, 'minuvo.db'));
  return {
    name,
    root,
    db,
    store: new DbSessionStore(db, log, opts.hooks),
    // A NEW connection to the same file: "after a restart" cases prove the data is persisted, not just cached.
    reopen: (hooks) => new DbSessionStore(openTestDatabase(join(root, 'minuvo.db')), log, hooks),
  };
}

/** Insert an account row so `owner_id` foreign keys hold (db backend only). */
export function seedUser(db: Database, id: string): void {
  db.prepare('INSERT OR IGNORE INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(
    id,
    id,
    `${id}@example.com`,
    'h',
    1,
  );
}
