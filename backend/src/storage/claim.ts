import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Database } from '../db/database';
import { scopeTokenOf } from '../db/search-docs';
import { withTransaction } from '../db/tx';
import { isValidSessionId } from './session-store';

export interface ClaimResult {
  claimed: string[];
  /** Sessions that already have an owner (left untouched). */
  skipped: number;
  /** Database rows (`sessions.owner_id`) that got the owner; absent when no database was given. */
  dbClaimed?: number;
}

/**
 * Give every ownerless session under `<dataDir>/sessions` to `userId` (ARCHITECTURE §14.4). Only `ownerId` is
 * added; v1 and v2 records keep their format. With `db`, ownerless rows of the `sessions` table are claimed too
 * (`owner_id IS NULL` only, so an owned meeting is never touched). Run while the server is stopped.
 */
export async function claimLegacySessions(dataDir: string, userId: string, db?: Database): Promise<ClaimResult> {
  const dbPart = db ? { dbClaimed: claimInDatabase(db, userId) } : {};
  const root = join(dataDir, 'sessions');
  let ids: string[];
  try {
    ids = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory() && isValidSessionId(d.name)).map((d) => d.name);
  } catch {
    return { claimed: [], skipped: 0, ...dbPart };
  }
  const result: ClaimResult = { claimed: [], skipped: 0, ...dbPart };
  for (const id of ids.sort()) {
    const path = join(root, id, 'session.json');
    let record: Record<string, unknown>;
    try {
      record = JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>;
    } catch {
      continue; // unreadable: the server reports it as not found anyway
    }
    if (typeof record !== 'object' || record === null || record.sessionId !== id) continue;
    if (typeof record.ownerId === 'string' && record.ownerId !== '') {
      result.skipped++;
      continue;
    }
    const tmp = `${path}.claim-${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ ...record, ownerId: userId }, null, 2));
    await rename(tmp, path);
    result.claimed.push(id);
  }
  return result;
}

function claimInDatabase(db: Database, userId: string): number {
  const table = db.prepare("SELECT 1 AS x FROM sqlite_master WHERE type = 'table' AND name = 'sessions'").get();
  if (!table) return 0;
  // Documents are re-tokened in the same transaction as the owner change (ARCHITECTURE §21.13). Databases from before
  // migration 007 have no scope_token column.
  const hasScope = db.prepare("SELECT 1 AS x FROM pragma_table_info('search_docs') WHERE name = 'scope_token'").get() !== undefined;
  return withTransaction(db, () => {
    if (hasScope) {
      db.prepare('UPDATE search_docs SET scope_token = ? WHERE session_id IN (SELECT id FROM sessions WHERE owner_id IS NULL)').run(scopeTokenOf(userId));
    }
    return Number(db.prepare('UPDATE sessions SET owner_id = ?, updated_at = ? WHERE owner_id IS NULL').run(userId, Date.now()).changes);
  });
}
