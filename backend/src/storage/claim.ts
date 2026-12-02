import { readdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { isValidSessionId } from './session-store';

export interface ClaimResult {
  claimed: string[];
  /** Sessions that already have an owner (left untouched). */
  skipped: number;
}

/**
 * Give every ownerless session under `<dataDir>/sessions` to `userId` (ARCHITECTURE §14.4). Only `ownerId` is
 * added; v1 and v2 records keep their format. Run while the server is stopped.
 */
export async function claimLegacySessions(dataDir: string, userId: string): Promise<ClaimResult> {
  const root = join(dataDir, 'sessions');
  let ids: string[];
  try {
    ids = (await readdir(root, { withFileTypes: true })).filter((d) => d.isDirectory() && isValidSessionId(d.name)).map((d) => d.name);
  } catch {
    return { claimed: [], skipped: 0 };
  }
  const result: ClaimResult = { claimed: [], skipped: 0 };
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
