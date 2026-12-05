import type { AccountExportFile, AccountExportSession, Bookmark, AccountUsageRecord, IntegrationProvider } from '@p01/shared';
import type { GlossaryRepository } from '../glossary/repository';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import type { MeetingDeletion } from './deletion';
import type { MeetingRepository } from './repository';

/** Limit of one provider revoke during account deletion. */
export const REVOKE_TIMEOUT_MS = 5000;

export type DeleteAccountResult = { ok: true; sessions: number } | { ok: false; reason: 'wrong_password' | 'live_meeting' | 'in_progress' };

export class ExportBusyError extends Error {
  constructor() {
    super('An export is already running.');
    this.name = 'ExportBusyError';
  }
}

export interface AccountServiceDeps {
  /** The database backend's repository (account features need it). */
  repository: MeetingRepository;
  sessions: {
    get(id: string): { hasEnded: boolean } | undefined;
    find(id: string): Promise<SessionView | null>;
    /** Refuse session.start / session.resume of the user (and unblock again on failure). */
    blockUser(userId: string): void;
    unblockUser(userId: string): void;
    /** Any in-memory session of the user that is running or starting. */
    hasLiveSessionOf(userId: string): boolean;
  };
  deletion: Pick<MeetingDeletion, 'deleteSession'>;
  auth: {
    verifyPassword(userId: string, password: string): Promise<boolean>;
    accountOf(userId: string): { id: string; name: string; email: string; createdAt: number } | null;
    deleteUser(userId: string): boolean;
  };
  integrations: {
    list(userId: string): { providers: Array<{ provider: IntegrationProvider; status: string }> };
    disconnect(userId: string, provider: IntegrationProvider): Promise<void>;
  };
  /** Usage records of the account for the export (ARCHITECTURE §21.7). Absent: the export has no `usage` key. */
  usage?: { recordsOf(userId: string): AccountUsageRecord[]; forgetUser(userId: string): void };
  /** Glossaries of the account (ARCHITECTURE §22.2): exported, and deleted with the account. */
  glossaries?: Pick<GlossaryRepository, 'listOwnedBy' | 'deleteOwnedBy'>;
  /** Bookmarks of the account's meetings for the export (§22.4); their deletion goes through MeetingDeletion. */
  bookmarks?: { list(sessionId: string): Bookmark[] };
  /** Closes the user's WebSocket connections (code 1008). */
  closeUserSockets: (userId: string) => void;
  log: Logger;
  now?: () => number;
  revokeTimeoutMs?: number;
}

/** Account deletion and data export (ARCHITECTURE §20.12). Never logs titles or meeting text. */
export class AccountService {
  private readonly exporting = new Set<string>();
  /** Users whose deletion is running: a second concurrent request must not touch the block of the first. */
  private readonly deleting = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly deps: AccountServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** True while an export of the user is running (a second one answers 429). */
  isExporting(userId: string): boolean {
    return this.exporting.has(userId);
  }

  /**
   * Checks the password (AuthError 429 when rate limited), then blocks new and resumed sessions of the user, refuses
   * while an owned meeting is live (nothing has been changed by then), and deletes sockets' connections,
   * integrations, meetings and the user row in that order. Single-flight per user: a concurrent second call answers
   * `in_progress` without touching anything. A failure unblocks the user; repeating the request
   * continues where it stopped (what is already gone is simply not there).
   */
  async deleteAccount(userId: string, password: string): Promise<DeleteAccountResult> {
    if (this.deleting.has(userId)) return { ok: false, reason: 'in_progress' };
    this.deleting.add(userId); // single-flight per user, taken before the first await
    try {
      return await this.runDeletion(userId, password);
    } finally {
      this.deleting.delete(userId);
    }
  }

  private async runDeletion(userId: string, password: string): Promise<DeleteAccountResult> {
    const d = this.deps;
    if (!(await d.auth.verifyPassword(userId, password))) return { ok: false, reason: 'wrong_password' };
    // Block first: revoking providers can take seconds, and the cookie or bearer token still work meanwhile.
    d.sessions.blockUser(userId);
    let done = false;
    try {
      if (this.hasLiveMeeting(userId)) return { ok: false, reason: 'live_meeting' };
      d.closeUserSockets(userId);
      await this.revokeIntegrations(userId);
      const ids = d.repository.sessionIdsOwnedBy(userId);
      for (const id of ids) {
        if ((await d.deletion.deleteSession(id, 'account')) === 'live') return { ok: false, reason: 'live_meeting' };
      }
      // Re-check right before the row goes: sockets that connected during the revocations are closed again.
      if (this.hasLiveMeeting(userId)) return { ok: false, reason: 'live_meeting' };
      d.closeUserSockets(userId);
      d.glossaries?.deleteOwnedBy(userId);
      d.usage?.forgetUser(userId); // flush and anonymize the meters before the user row (and its foreign keys) go
      d.auth.deleteUser(userId);
      done = true;
      d.log.info('account deleted', { userId, sessions: ids.length });
      return { ok: true, sessions: ids.length };
    } finally {
      // After a successful deletion the user id never comes back, so it can stay blocked.
      if (!done) d.sessions.unblockUser(userId);
    }
  }

  /** Running meetings of the user: in memory (also ones without a row yet) or stored as live and held in memory. */
  private hasLiveMeeting(userId: string): boolean {
    const d = this.deps;
    if (d.sessions.hasLiveSessionOf(userId)) return true;
    return d.repository.sessionIdsOwnedBy(userId).some((id) => {
      const live = d.sessions.get(id);
      return live !== undefined && !live.hasEnded;
    });
  }

  private async revokeIntegrations(userId: string): Promise<void> {
    const d = this.deps;
    const connected = d.integrations.list(userId).providers.filter((p) => p.status !== 'not_connected');
    await Promise.all(
      connected.map(async ({ provider }) => {
        let timer: NodeJS.Timeout | undefined;
        const outcome = await Promise.race([
          d.integrations.disconnect(userId, provider).then(() => 'revoked' as const, () => 'failed' as const),
          new Promise<'timeout'>((resolve) => {
            timer = setTimeout(() => resolve('timeout'), d.revokeTimeoutMs ?? REVOKE_TIMEOUT_MS);
            timer.unref();
          }),
        ]);
        clearTimeout(timer);
        d.log.info('integration revoked on account deletion', { provider, outcome });
      }),
    );
  }

  /**
   * Streams the export: `write` gets the header, then one serialised meeting per call (oldest first), then the
   * closing bracket, so memory is bounded by one meeting. Throws {@link ExportBusyError} when the user already
   * has an export running. Returns the number of meetings and bytes written.
   */
  async exportAccount(userId: string, write: (chunk: string) => Promise<void>): Promise<{ sessions: number; bytes: number } | null> {
    const d = this.deps;
    const account = d.auth.accountOf(userId);
    if (!account) return null;
    if (this.exporting.has(userId)) throw new ExportBusyError();
    this.exporting.add(userId);
    const started = this.now();
    let bytes = 0;
    const out = async (chunk: string): Promise<void> => {
      bytes += Buffer.byteLength(chunk);
      await write(chunk);
    };
    try {
      // Before the first byte: a failing lookup then still answers a clean 500.
      const ids = d.repository.sessionIdsOwnedBy(userId);
      const header: Omit<AccountExportFile, 'sessions'> = {
        schemaVersion: 1,
        exportedAt: new Date(started).toISOString(),
        account: { id: account.id, name: account.name, email: account.email, createdAt: new Date(account.createdAt).toISOString() },
      };
      await out(`${JSON.stringify(header).slice(0, -1)},"sessions":[`);
      let count = 0;
      for (const id of ids) {
        const view = await d.sessions.find(id);
        if (!view) continue; // deleted while the export runs
        const meta = d.repository.getMeta(id);
        await out((count > 0 ? ',' : '') + JSON.stringify(toExportSession(view, meta?.title ?? null, meta?.customTitle ?? false, d.bookmarks?.list(id) ?? [])));
        count++;
      }
      // Glossaries are listed only when the account has some, so the file of an account without them is unchanged.
      const glossaries = d.glossaries?.listOwnedBy(userId) ?? [];
      const tail = [d.usage ? `"usage":${JSON.stringify(d.usage.recordsOf(userId))}` : null, glossaries.length > 0 ? `"glossaries":${JSON.stringify(glossaries)}` : null];
      await out(`]${tail.filter((t) => t !== null).map((t) => `,${t}`).join('')}}`);
      d.log.info('account exported', { userId, sessions: count, bytes, durationMs: this.now() - started });
      return { sessions: count, bytes };
    } finally {
      this.exporting.delete(userId);
    }
  }
}

function toExportSession(view: SessionView, title: string | null, customTitle: boolean, bookmarks: Bookmark[]): AccountExportSession {
  return {
    sessionId: view.sessionId,
    title,
    customTitle,
    state: view.state,
    config: view.config,
    startedAt: view.startedAt,
    endedAt: view.endedAt,
    endReason: view.endReason,
    durationMs: view.durationMs,
    consent: view.consent ?? null,
    segments: view.segments,
    speakers: view.speakers,
    notes: view.notes,
    finalNotes: view.finalNotes,
    liveNotes: view.liveNotes,
    ...(bookmarks.length > 0 ? { bookmarks } : {}),
  };
}
