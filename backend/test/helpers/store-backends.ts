import { join } from 'node:path';
import type { Database } from '../../src/db/database';
import { openDatabase } from '../../src/db/database';
import { silentLogger, type Logger } from '../../src/log';
import { DbSessionStore } from '../../src/storage/db-session-store';
import { FileSessionStore, type SessionStore, type StoreHooks } from '../../src/storage/session-store';
import { makeTmpDir } from './tmp';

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
  const db = openDatabase(join(root, 'minuvo.db'));
  return {
    name,
    root,
    db,
    store: new DbSessionStore(db, log, opts.hooks),
    // A NEW connection to the same file: "after a restart" cases prove the data is persisted, not just cached.
    reopen: (hooks) => new DbSessionStore(openDatabase(join(root, 'minuvo.db')), log, hooks),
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
