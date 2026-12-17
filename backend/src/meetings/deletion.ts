import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import type { SessionId } from '@p01/shared';
import type { Logger } from '../log';
import { isValidSessionId } from '../storage/session-store';
import { tempAudioDir } from '../session/audio-retention';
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
  /** Bookmarks have no foreign key to the meeting, so they are removed here (ARCHITECTURE §22.4). */
  bookmarks?: { deleteSession(sessionId: string): number };
  log: Logger;
  /** Test hook; default `fs.rm(path, {recursive, force})`. */
  removeDir?: (path: string) => Promise<void>;
}

/** Deletes one meeting everywhere (ARCHITECTURE §20.11). Works in both storage modes. */
export class MeetingDeletion {
  constructor(private readonly deps: MeetingDeletionDeps) {}

  /**
   * Order: live check, related rows, caches, folder, meeting rows. A failure leaves the meeting reachable, so the call
   * can be repeated. Never logs titles or text.
   * Returns 'live' (nothing deleted) while the meeting is running; throws on a storage failure.
   */
  async deleteSession(id: SessionId, reason: DeletionReason): Promise<DeletionOutcome> {
    const d = this.deps;
    if (!isValidSessionId(id)) throw new Error('invalid session id');
    if ((await d.sessions.forget(id)) === 'live') return 'live';
    // Every step that fails is logged with the error name only, then rethrown. Rows outside the meeting go FIRST and
    // the meeting itself last, so a failed DELETE leaves a reachable meeting and a repeat finishes it (no orphans).
    const step = async (name: string, fn: () => unknown): Promise<void> => {
      try {
        await fn();
      } catch (err) {
        d.log.error('meeting deletion step failed', { sessionId: id, step: name, errName: err instanceof Error ? err.name : 'unknown' });
        throw err;
      }
    };
    /** Rows and cache entries outside the meeting tables. Idempotent: it runs before the folder and again after the rows. */
    const related = async (): Promise<void> => {
      await step('export_jobs', () => d.jobStore.deleteForSession(id));
      await step('email_sends', () => d.emailLog?.deleteForSession(id));
      await step('share_deliveries', () => d.share.deleteDeliveriesForSession(id));
      await step('export_cache', () => d.exportCache.evictSession(id));
      await step('bookmarks', () => d.bookmarks?.deleteSession(id));
    };
    try {
      await related();
      // Folder, then rows: each of them is what makes the meeting reachable (files / db mode), so it goes last-ish and
      // any failure leaves a meeting that a repeated DELETE can still find and finish.
      // Temp audio of the speaker pass (§17.13), normally already gone; force: a missing file is fine.
      await step('temp_audio', () => rm(join(tempAudioDir(d.dataDir), `${id}.pcm`), { force: true }));
      await step('folder', () => (d.removeDir ?? ((p) => rm(p, { recursive: true, force: true })))(join(d.dataDir, 'sessions', id)));
      await step('rows', () => d.repository?.deleteSession(id));
      // The folder step is asynchronous: an export render or a share/export job that was already running may have
      // refilled the cache or written rows meanwhile. Clean once more; the meeting is gone, so a failure here is only logged.
      await related().catch(() => undefined);
    } finally {
      d.sessions.unforget(id);
    }
    d.log.info('meeting deleted', { sessionId: id, reason });
    return 'deleted';
  }
}
