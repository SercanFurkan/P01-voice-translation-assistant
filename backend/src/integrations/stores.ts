import { randomUUID } from 'node:crypto';
import type { ErrorCode, ExportJobStatus, JobDestination, IntegrationProvider, IntegrationStatus } from '@p01/shared';
import type { Database } from '../db/database';

export interface IntegrationRow {
  id: string;
  userId: string;
  provider: IntegrationProvider;
  tokenCiphertext: string;
  scopes: string[];
  accountLabel: string | null;
  status: IntegrationStatus;
  createdAt: number;
  updatedAt: number;
}

const str = (v: unknown): string => String(v);
const num = (v: unknown): number => Number(v);

function toIntegration(row: Record<string, unknown> | undefined): IntegrationRow | null {
  if (!row) return null;
  return {
    id: str(row.id),
    userId: str(row.user_id),
    provider: str(row.provider) as IntegrationProvider,
    tokenCiphertext: str(row.token_ciphertext),
    scopes: str(row.scopes).split(' ').filter((s) => s !== ''),
    accountLabel: row.account_label === null ? null : str(row.account_label),
    status: str(row.status) as IntegrationStatus,
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

/** SQLite persistence of provider connections. Tokens arrive here already encrypted. */
export class IntegrationStore {
  constructor(private readonly db: Database) {}

  find(userId: string, provider: IntegrationProvider): IntegrationRow | null {
    return toIntegration(this.db.prepare('SELECT * FROM integrations WHERE user_id = ? AND provider = ?').get(userId, provider));
  }

  list(userId: string): IntegrationRow[] {
    return this.db
      .prepare('SELECT * FROM integrations WHERE user_id = ?')
      .all(userId)
      .map((r) => toIntegration(r)!);
  }

  /** Insert, or replace tokens/scopes/label of an existing connection (status back to `connected`). */
  upsert(input: { userId: string; provider: IntegrationProvider; tokenCiphertext: string; scopes: string[]; accountLabel: string | null; now: number }): void {
    this.db
      .prepare(
        `INSERT INTO integrations (id, user_id, provider, token_ciphertext, scopes, account_label, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, 'connected', ?, ?)
         ON CONFLICT(user_id, provider) DO UPDATE SET token_ciphertext = excluded.token_ciphertext, scopes = excluded.scopes,
           account_label = excluded.account_label, status = 'connected', updated_at = excluded.updated_at`,
      )
      .run(randomUUID(), input.userId, input.provider, input.tokenCiphertext, input.scopes.join(' '), input.accountLabel, input.now, input.now);
  }

  /** Compare-and-swap: replace the ciphertext only if it still equals `expected` (a reconnect in between wins). */
  updateCiphertext(userId: string, provider: IntegrationProvider, tokenCiphertext: string, expected: string, now: number): boolean {
    const res = this.db
      .prepare('UPDATE integrations SET token_ciphertext = ?, updated_at = ? WHERE user_id = ? AND provider = ? AND token_ciphertext = ?')
      .run(tokenCiphertext, now, userId, provider, expected);
    return Number(res.changes) > 0;
  }

  /** With `expectedCiphertext` the status only changes while the row still holds that ciphertext. */
  setStatus(userId: string, provider: IntegrationProvider, status: IntegrationStatus, now: number, expectedCiphertext?: string): boolean {
    const res =
      expectedCiphertext === undefined
        ? this.db.prepare('UPDATE integrations SET status = ?, updated_at = ? WHERE user_id = ? AND provider = ?').run(status, now, userId, provider)
        : this.db
            .prepare('UPDATE integrations SET status = ?, updated_at = ? WHERE user_id = ? AND provider = ? AND token_ciphertext = ?')
            .run(status, now, userId, provider, expectedCiphertext);
    return Number(res.changes) > 0;
  }

  delete(userId: string, provider: IntegrationProvider): void {
    this.db.prepare('DELETE FROM integrations WHERE user_id = ? AND provider = ?').run(userId, provider);
  }
}

export interface ExportJobRow {
  id: string;
  userId: string;
  sessionId: string;
  destination: JobDestination;
  status: ExportJobStatus;
  url: string | null;
  errorCode: ErrorCode | null;
  errorMessage: string | null;
  retryable: boolean | null;
  createdAt: number;
  updatedAt: number;
}

function toJob(row: Record<string, unknown> | undefined): ExportJobRow | null {
  if (!row) return null;
  return {
    id: str(row.id),
    userId: str(row.user_id),
    sessionId: str(row.session_id),
    destination: str(row.destination) as JobDestination,
    status: str(row.status) as ExportJobStatus,
    url: row.url === null ? null : str(row.url),
    errorCode: row.error_code === null ? null : (str(row.error_code) as ErrorCode),
    errorMessage: row.error_message === null ? null : str(row.error_message),
    retryable: row.retryable === null ? null : num(row.retryable) === 1,
    createdAt: num(row.created_at),
    updatedAt: num(row.updated_at),
  };
}

export const RESTART_MESSAGE = 'Interrupted by a server restart.';

export class ExportJobStore {
  constructor(private readonly db: Database) {}

  create(input: { userId: string; sessionId: string; destination: JobDestination; now: number }): ExportJobRow {
    const id = randomUUID();
    this.db
      .prepare("INSERT INTO export_jobs (id, user_id, session_id, destination, status, created_at, updated_at) VALUES (?, ?, ?, ?, 'pending', ?, ?)")
      .run(id, input.userId, input.sessionId, input.destination, input.now, input.now);
    return this.find(id)!;
  }

  find(id: string): ExportJobRow | null {
    return toJob(this.db.prepare('SELECT * FROM export_jobs WHERE id = ?').get(id));
  }

  /** Deletes every job row of a meeting (ARCHITECTURE §20.11). A job still running later updates no row, which is harmless. */
  deleteForSession(sessionId: string): number {
    return Number(this.db.prepare('DELETE FROM export_jobs WHERE session_id = ?').run(sessionId).changes);
  }

  /** Pending Notion, Google Docs and email jobs: what the 3-job cap of §18.5 counts. Slack/webhook deliveries have their own runner. */
  countPendingExports(userId: string): number {
    return num(this.db.prepare("SELECT COUNT(*) AS n FROM export_jobs WHERE user_id = ? AND status = 'pending' AND destination IN ('notion', 'google-docs', 'email')").get(userId)?.n);
  }

  /** Queued + running Slack/webhook deliveries of a user (§19.8 cap). */
  countPendingDeliveries(userId: string): number {
    return num(this.db.prepare("SELECT COUNT(*) AS n FROM export_jobs WHERE user_id = ? AND status = 'pending' AND destination IN ('webhook', 'slack_webhook')").get(userId)?.n);
  }

  countPending(userId: string): number {
    return num(this.db.prepare("SELECT COUNT(*) AS n FROM export_jobs WHERE user_id = ? AND status = 'pending'").get(userId)?.n);
  }

  markDone(id: string, url: string | null, now: number): void {
    this.db.prepare("UPDATE export_jobs SET status = 'done', url = ?, updated_at = ? WHERE id = ?").run(url, now, id);
  }

  markFailed(id: string, error: { code: ErrorCode; message: string; retryable: boolean }, now: number): void {
    this.db
      .prepare("UPDATE export_jobs SET status = 'failed', error_code = ?, error_message = ?, retryable = ?, updated_at = ? WHERE id = ?")
      .run(error.code, error.message, error.retryable ? 1 : 0, now, id);
  }

  /** Startup: nothing survives a restart in memory, so every pending job fails (retryable). Returns the count. */
  failPending(now: number): number {
    const res = this.db
      .prepare("UPDATE export_jobs SET status = 'failed', error_code = 'EXPORT_FAILED', error_message = ?, retryable = 1, updated_at = ? WHERE status = 'pending'")
      .run(RESTART_MESSAGE, now);
    // Sharing rows of those jobs can never finish either; a pending email row would use up a limit for ever (§19.3).
    this.db.prepare("UPDATE email_sends SET status = 'failed', updated_at = ? WHERE status = 'pending'").run(now);
    this.db.prepare("UPDATE share_deliveries SET status = 'failed', updated_at = ? WHERE status = 'pending'").run(now);
    return Number(res.changes);
  }
}
