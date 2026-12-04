import { readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from '../db/database';
import type { Logger } from '../log';
import { errInfo, type DbSessionStore } from './db-session-store';
import { isValidSessionId, type SessionStore } from './session-store';

export interface ImportReport {
  imported: number;
  alreadyImported: number;
  failed: number;
  ownerMissing: number;
}

export interface ImportDeps {
  dataDir: string;
  /** Reader of the legacy folders. Only its `load` is ever called: source folders are never written. */
  fileStore: Pick<SessionStore, 'load'>;
  dbStore: Pick<DbSessionStore, 'importView'>;
  db: Database;
  log: Logger;
  now?: () => number;
}

/**
 * Import `<dataDir>/sessions/*` folders that are not in the database yet (ARCHITECTURE 20.9). Idempotent: a folder
 * already in `legacy_imports` or `sessions` is skipped. One bad folder never stops the rest and never throws.
 */
export async function importLegacySessions(deps: ImportDeps): Promise<ImportReport> {
  const now = deps.now ?? Date.now;
  const started = now();
  const report: ImportReport = { imported: 0, alreadyImported: 0, failed: 0, ownerMissing: 0 };
  const root = join(deps.dataDir, 'sessions');

  let ids: string[];
  try {
    ids = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory() && isValidSessionId(d.name)).map((d) => d.name).sort();
  } catch {
    return report; // no folder: nothing to import
  }

  const known = deps.db.prepare('SELECT 1 AS x FROM legacy_imports WHERE session_id = ? UNION ALL SELECT 1 FROM sessions WHERE id = ?');
  const userExists = deps.db.prepare('SELECT 1 AS x FROM users WHERE id = ?');

  for (const id of ids) {
    try {
      if (known.get(id, id) !== undefined) {
        report.alreadyImported++;
        continue;
      }
      const view = await deps.fileStore.load(id);
      const layout = view ? await readLayout(join(root, id, 'session.json')) : null;
      if (!view || !layout) {
        report.failed++;
        deps.log.warn('legacy import failed: folder unreadable', { sessionId: id });
        continue;
      }
      if (view.ownerId && userExists.get(view.ownerId) === undefined) {
        report.ownerMissing++;
        deps.log.warn('legacy import skipped: owner account is missing', { sessionId: id });
        continue;
      }
      deps.dbStore.importView(view, layout);
      report.imported++;
    } catch (err) {
      // A concurrent importer (server + CLI) may have won the race for this folder.
      if (known.get(id, id) !== undefined) {
        report.alreadyImported++;
        continue;
      }
      report.failed++;
      deps.log.warn('legacy import failed', { sessionId: id, ...errInfo(err) });
    }
  }
  deps.log.info('legacy import', { ...report, durationMs: now() - started });
  return report;
}

async function readLayout(path: string): Promise<'v1' | 'v2' | null> {
  try {
    const version = (JSON.parse(await readFile(path, 'utf8')) as { version?: unknown }).version;
    return version === 1 ? 'v1' : version === 2 ? 'v2' : null;
  } catch {
    return null;
  }
}
