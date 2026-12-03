import { randomBytes, randomUUID } from 'node:crypto';
import type { CreateShareDestinationRequest, LanguageCode, ShareDestination, ShareDestinationKind, ShareEvent } from '@p01/shared';
import type { Database } from '../db/database';
import { decryptText, encryptText } from '../integrations/crypto';

export const MAX_DESTINATIONS_PER_USER = 10;

/** `https://<host>/…<last 4 chars of the path>`; the full URL is never returned again. */
export function maskUrl(raw: string): string {
  const u = new URL(raw);
  return `${u.protocol}//${u.host}/…${u.pathname.slice(-4)}`;
}

/** What is stored encrypted per destination. */
interface Secrets {
  url: string;
  secret?: string;
}

export interface DestinationRow {
  id: string;
  userId: string;
  kind: ShareDestinationKind;
  name: string;
  maskedUrl: string;
  events: ShareEvent[];
  lang: LanguageCode | null;
  autoSend: boolean;
  createdAt: number;
}

/** A destination with its decrypted URL and secret, for delivery only. Never serialise it. */
export interface DestinationTarget extends DestinationRow {
  url: string;
  secret: string | null;
}

const aadOf = (userId: string, id: string): string => `${userId}:destination:${id}`;

function toRow(r: Record<string, unknown> | undefined): DestinationRow | null {
  if (!r) return null;
  return {
    id: String(r.id),
    userId: String(r.user_id),
    kind: String(r.kind) as ShareDestinationKind,
    name: String(r.name),
    maskedUrl: String(r.masked_url),
    events: JSON.parse(String(r.events)) as ShareEvent[],
    lang: r.lang === null ? null : (String(r.lang) as LanguageCode),
    autoSend: Number(r.auto_send) === 1,
    createdAt: Number(r.created_at),
  };
}

export function toPublicDestination(row: DestinationRow): ShareDestination {
  return {
    id: row.id,
    kind: row.kind,
    name: row.name,
    maskedUrl: row.maskedUrl,
    events: row.events,
    lang: row.lang,
    autoSend: row.autoSend,
    createdAt: new Date(row.createdAt).toISOString(),
  };
}

/** SQLite store of share destinations; URL and secret are encrypted with the §18.3 key and a per-row AAD. */
export class DestinationStore {
  constructor(
    private readonly db: Database,
    private readonly key: Buffer,
    private readonly now: () => number,
  ) {}

  count(userId: string): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM share_destinations WHERE user_id = ?').get(userId)?.n);
  }

  /** Returns the row and the secret (webhook only, shown once by the caller). */
  create(userId: string, input: CreateShareDestinationRequest): { row: DestinationRow; secret: string | null } {
    const id = randomUUID();
    const secret = input.kind === 'webhook' ? `whsec_${randomBytes(32).toString('base64url')}` : null;
    const payload: Secrets = { url: input.url, ...(secret ? { secret } : {}) };
    this.db
      .prepare(
        'INSERT INTO share_destinations (id, user_id, kind, name, ciphertext, masked_url, events, lang, auto_send, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      )
      .run(
        id,
        userId,
        input.kind,
        input.name,
        encryptText(this.key, aadOf(userId, id), JSON.stringify(payload)),
        maskUrl(input.url),
        JSON.stringify(input.events),
        input.lang ?? null,
        input.autoSend ? 1 : 0,
        this.now(),
      );
    return { row: this.find(userId, id)!, secret };
  }

  find(userId: string, id: string): DestinationRow | null {
    return toRow(this.db.prepare('SELECT * FROM share_destinations WHERE id = ? AND user_id = ?').get(id, userId));
  }

  list(userId: string): DestinationRow[] {
    return this.db
      .prepare('SELECT * FROM share_destinations WHERE user_id = ? ORDER BY created_at, rowid')
      .all(userId)
      .map((r) => toRow(r)!);
  }

  /** Destinations with `autoSend` that listen to `notes.ready`. */
  autoSend(userId: string): DestinationRow[] {
    return this.list(userId).filter((d) => d.autoSend && d.events.includes('notes.ready'));
  }

  /** Decrypts for a delivery. Null when the row is gone or its ciphertext cannot be read. */
  target(userId: string, id: string): DestinationTarget | null {
    const raw = this.db.prepare('SELECT ciphertext FROM share_destinations WHERE id = ? AND user_id = ?').get(id, userId);
    const row = this.find(userId, id);
    if (!raw || !row) return null;
    const text = decryptText(this.key, aadOf(userId, id), String(raw.ciphertext));
    if (text === null) return null;
    try {
      const s = JSON.parse(text) as Secrets;
      return { ...row, url: s.url, secret: s.secret ?? null };
    } catch {
      return null;
    }
  }

  delete(userId: string, id: string): boolean {
    return Number(this.db.prepare('DELETE FROM share_destinations WHERE id = ? AND user_id = ?').run(id, userId).changes) > 0;
  }
}
