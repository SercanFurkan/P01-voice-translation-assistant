import { createHmac, hkdfSync, randomUUID } from 'node:crypto';
import type { Database } from '../../db/database';

export const MAX_EMAILS_PER_SESSION = 3;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

export type EmailLimitResult = { ok: true } | { ok: false; scope: 'hour' | 'day' | 'session'; retryAfterMs?: number };

/** HMAC-SHA256 hex of a lower-cased address under a key derived from TOKEN_ENCRYPTION_KEY (HKDF, info `minuvo-recipient-hash`). */
export function recipientHasher(encryptionKey: Buffer): (address: string) => string {
  const key = Buffer.from(hkdfSync('sha256', encryptionKey, Buffer.alloc(0), 'minuvo-recipient-hash', 32));
  return (address) => createHmac('sha256', key).update(address.toLowerCase()).digest('hex');
}

/**
 * The send log and the limits built on it (ARCHITECTURE §19.3): rows hold hashed recipients, counts, status and time,
 * never subject, body or attachments. A limit counts `pending` and `sent` rows of its window.
 */
export class EmailLog {
  constructor(
    private readonly db: Database,
    private readonly hash: (address: string) => string,
    private readonly now: () => number,
    private readonly limits: { perHour: number; perDay: number },
  ) {}

  private count(sql: string, ...params: Array<string | number>): { n: number; oldest: number | null } {
    const row = this.db.prepare(sql).get(...params);
    return { n: Number(row?.n ?? 0), oldest: row?.oldest === null || row?.oldest === undefined ? null : Number(row.oldest) };
  }

  check(userId: string, sessionId: string): EmailLimitResult {
    const now = this.now();
    for (const [scope, window, max] of [
      ['hour', HOUR_MS, this.limits.perHour],
      ['day', DAY_MS, this.limits.perDay],
    ] as const) {
      const { n, oldest } = this.count(
        "SELECT COUNT(*) AS n, MIN(created_at) AS oldest FROM email_sends WHERE user_id = ? AND status IN ('pending', 'sent') AND created_at > ?",
        userId,
        now - window,
      );
      if (n >= max) return { ok: false, scope, retryAfterMs: Math.max(1000, (oldest ?? now) + window - now) };
    }
    const session = this.count("SELECT COUNT(*) AS n, NULL AS oldest FROM email_sends WHERE session_id = ? AND status IN ('pending', 'sent')", sessionId);
    if (session.n >= MAX_EMAILS_PER_SESSION) return { ok: false, scope: 'session' };
    return { ok: true };
  }

  /** Inserts a `pending` row (counted at once, so concurrent requests cannot exceed a limit). Returns its id. */
  begin(userId: string, sessionId: string, recipients: readonly string[]): string {
    const id = randomUUID();
    const t = this.now();
    this.db
      .prepare("INSERT INTO email_sends (id, user_id, session_id, recipient_hashes, recipient_count, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'pending', ?, ?)")
      .run(id, userId, sessionId, JSON.stringify(recipients.map(this.hash)), recipients.length, t, t);
    return id;
  }

  /** Deletes the send log rows of a meeting (ARCHITECTURE §20.11). */
  deleteForSession(sessionId: string): number {
    return Number(this.db.prepare('DELETE FROM email_sends WHERE session_id = ?').run(sessionId).changes);
  }

  finish(id: string, jobId: string, status: 'sent' | 'failed'): void {
    this.db.prepare('UPDATE email_sends SET job_id = ?, status = ?, updated_at = ? WHERE id = ?').run(jobId, status, this.now(), id);
  }
}
