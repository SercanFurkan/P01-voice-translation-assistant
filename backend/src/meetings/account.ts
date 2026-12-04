import type { AccountExportFile, AccountExportSession, IntegrationProvider } from '@p01/shared';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import type { MeetingDeletion } from './deletion';
import type { MeetingRepository } from './repository';

/** Limit of one provider revoke during account deletion. */
export const REVOKE_TIMEOUT_MS = 5000;

export type DeleteAccountResult = { ok: true; sessions: number } | { ok: false; reason: 'wrong_password' | 'live_meeting' };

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
  /** Closes the user's WebSocket connections (code 1008). */
  closeUserSockets: (userId: string) => void;
  log: Logger;
  now?: () => number;
  revokeTimeoutMs?: number;
}

/** Account deletion and data export (ARCHITECTURE §20.12). Never logs titles or meeting text. */
export class AccountService {
  private readonly exporting = new Set<string>();
  private readonly now: () => number;

  constructor(private readonly deps: AccountServiceDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** True while an export of the user is running (a second one answers 429). */
  isExporting(userId: string): boolean {
    return this.exporting.has(userId);
  }

  /**
   * Checks the password (AuthError 429 when rate limited), refuses while an owned meeting is live, then deletes
   * sockets' connections, integrations, meetings and the user row in that order. Repeating after a failure
   * continues where it stopped (what is already gone is simply not there).
   */
  async deleteAccount(userId: string, password: string): Promise<DeleteAccountResult> {
    const d = this.deps;
    if (!(await d.auth.verifyPassword(userId, password))) return { ok: false, reason: 'wrong_password' };
    const ids = d.repository.sessionIdsOwnedBy(userId);
    if (ids.some((id) => {
      const live = d.sessions.get(id);
      return live !== undefined && !live.hasEnded;
    })) return { ok: false, reason: 'live_meeting' };

    d.closeUserSockets(userId);
    await this.revokeIntegrations(userId);
    for (const id of ids) {
      if ((await d.deletion.deleteSession(id, 'account')) === 'live') return { ok: false, reason: 'live_meeting' };
    }
    d.auth.deleteUser(userId);
    d.log.info('account deleted', { userId, sessions: ids.length });
    return { ok: true, sessions: ids.length };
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
      const header: Omit<AccountExportFile, 'sessions'> = {
        schemaVersion: 1,
        exportedAt: new Date(started).toISOString(),
        account: { id: account.id, name: account.name, email: account.email, createdAt: new Date(account.createdAt).toISOString() },
      };
      await out(`${JSON.stringify(header).slice(0, -1)},"sessions":[`);
      let count = 0;
      for (const id of d.repository.sessionIdsOwnedBy(userId)) {
        const view = await d.sessions.find(id);
        if (!view) continue; // deleted while the export runs
        const meta = d.repository.getMeta(id);
        await out((count > 0 ? ',' : '') + JSON.stringify(toExportSession(view, meta?.title ?? null, meta?.customTitle ?? false)));
        count++;
      }
      await out(']}');
      d.log.info('account exported', { userId, sessions: count, bytes, durationMs: this.now() - started });
      return { sessions: count, bytes };
    } finally {
      this.exporting.delete(userId);
    }
  }
}

function toExportSession(view: SessionView, title: string | null, customTitle: boolean): AccountExportSession {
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
  };
}
