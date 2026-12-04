import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionId } from '@p01/shared';
import type { Logger } from '../log';
import { isValidSessionId } from '../storage/session-store';
import type { MeetingRepository } from './repository';

export type DeletionReason = 'user' | 'account' | 'retention';
export type DeletionOutcome = 'deleted' | 'live';

export interface MeetingDeletionDeps {
  /** DATA_DIR; the meeting folder is `<dataDir>/sessions/<id>`. */
  dataDir: string;
  sessions: {
    forget(id: SessionId): Promise<'live' | 'ok'>;
    unforget(id: SessionId): void;
  };
  /** Null with STORAGE_BACKEND=files. */
  repository: MeetingRepository | null;
  jobStore: { deleteForSession(sessionId: string): number };
  emailLog: { deleteForSession(sessionId: string): number } | null;
  share: { deleteDeliveriesForSession(sessionId: string): number };
  exportCache: { evictSession(sessionId: string): void };
  log: Logger;
  /** Test hook; default `fs.rm(path, {recursive, force})`. */
  removeDir?: (path: string) => Promise<void>;
}

/** Deletes one meeting everywhere (ARCHITECTURE §20.11). Works in both storage modes. */
export class MeetingDeletion {
  constructor(private readonly deps: MeetingDeletionDeps) {}

  /**
   * Order: live check, folder, rows, related rows, caches. A failure of the folder removal leaves everything else
   * intact, so the call can be repeated. Never logs titles or text.
   * Returns 'live' (nothing deleted) while the meeting is running; throws on a storage failure.
   */
  async deleteSession(id: SessionId, reason: DeletionReason): Promise<DeletionOutcome> {
    const d = this.deps;
    if (!isValidSessionId(id)) throw new Error('invalid session id');
    if ((await d.sessions.forget(id)) === 'live') return 'live';
    try {
      try {
        await (d.removeDir ?? ((p) => rm(p, { recursive: true, force: true })))(join(d.dataDir, 'sessions', id));
      } catch (err) {
        d.log.error('meeting folder removal failed', { sessionId: id, errName: err instanceof Error ? err.name : 'unknown' });
        throw err;
      }
      d.repository?.deleteSession(id);
      d.jobStore.deleteForSession(id);
      d.emailLog?.deleteForSession(id);
      d.share.deleteDeliveriesForSession(id);
      d.exportCache.evictSession(id);
    } finally {
      d.sessions.unforget(id);
    }
    d.log.info('meeting deleted', { sessionId: id, reason });
    return 'deleted';
  }
}
