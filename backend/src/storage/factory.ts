import type { AppConfig } from '../config';
import type { Database } from '../db/database';
import type { Logger } from '../log';
import type { MeetingRepository } from '../meetings/repository';
import { SqliteMeetingRepository } from '../meetings/sqlite-repository';
import { DbSessionStore } from './db-session-store';
import { importLegacySessions, type ImportReport } from './importer';
import { FileSessionStore, type SessionStore, type StoreHooks } from './session-store';

export type { ImportReport } from './importer';

export interface SessionStorage {
  backend: 'files' | 'db';
  store: SessionStore;
  /** null with STORAGE_BACKEND=files. */
  repository: MeetingRepository | null;
  /** db: imports the DATA_DIR/sessions/* folders not imported yet (ARCHITECTURE 20.9); files: all zeros. Never throws for one bad folder. */
  importLegacy(): Promise<ImportReport>;
}

/** The only place that chooses the storage backend (ARCHITECTURE 20.6). */
export function createSessionStorage(deps: { config: AppConfig; db: Database; log: Logger; hooks?: StoreHooks }): SessionStorage {
  const { config, db, log, hooks } = deps;
  if (config.storageBackend === 'files') {
    return {
      backend: 'files',
      store: new FileSessionStore(config.dataDir, log, hooks),
      repository: null,
      importLegacy: async () => ({ imported: 0, alreadyImported: 0, failed: 0, ownerMissing: 0 }),
    };
  }
  const dbStore = new DbSessionStore(db, log, hooks);
  // The importer reads folders with a hook-less file store: a read problem is a failed import, not a client warning.
  const fileStore = new FileSessionStore(config.dataDir, log);
  return {
    backend: 'db',
    store: dbStore,
    repository: new SqliteMeetingRepository(db),
    importLegacy: () => importLegacySessions({ dataDir: config.dataDir, fileStore, dbStore, db, log }),
  };
}
