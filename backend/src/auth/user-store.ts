import type { AuthUser } from '@p01/shared';
import type { Database } from '../db/database';

export interface StoredUser extends AuthUser {
  passwordHash: string;
  createdAt: number;
}

export interface AuthSessionRow {
  userId: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
}

export interface ExtensionTokenRow {
  userId: string;
  expiresAt: number;
}

/**
 * Persistence of accounts and credentials. Secrets arrive here only as hashes.
 * The SQLite implementation below is the only one; tests open it on `:memory:`.
 */
export interface UserStore {
  /** False if the email is taken (unique constraint). */
  createUser(user: StoredUser): boolean;
  findUserByEmail(email: string): StoredUser | null;
  findUserById(id: string): StoredUser | null;

  createAuthSession(tokenHash: string, row: AuthSessionRow): void;
  findAuthSession(tokenHash: string): AuthSessionRow | null;
  touchAuthSession(tokenHash: string, lastSeenAt: number): void;
  deleteAuthSession(tokenHash: string): void;

  createExtensionToken(tokenHash: string, row: ExtensionTokenRow & { createdAt: number }): void;
  findExtensionToken(tokenHash: string): ExtensionTokenRow | null;
  deleteExtensionToken(tokenHash: string): void;
  /** Returns how many tokens were revoked. */
  deleteExtensionTokensForUser(userId: string): number;

  /** Drop expired login sessions and tokens. */
  purgeExpired(now: number): void;

  /** Deletes the account; ON DELETE CASCADE removes its login sessions, tokens, integrations, jobs, destinations and email log. */
  deleteUser(userId: string): boolean;
}

const num = (v: unknown): number => Number(v);
const str = (v: unknown): string => String(v);

export class SqliteUserStore implements UserStore {
  constructor(private readonly db: Database) {}

  createUser(u: StoredUser): boolean {
    try {
      this.db
        .prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .run(u.id, u.name, u.email, u.passwordHash, u.createdAt);
      return true;
    } catch (err) {
      if (err instanceof Error && /UNIQUE constraint failed: users\.email/.test(err.message)) return false;
      throw err;
    }
  }

  findUserByEmail(email: string): StoredUser | null {
    return toUser(this.db.prepare('SELECT * FROM users WHERE email = ?').get(email));
  }

  findUserById(id: string): StoredUser | null {
    return toUser(this.db.prepare('SELECT * FROM users WHERE id = ?').get(id));
  }

  createAuthSession(tokenHash: string, r: AuthSessionRow): void {
    this.db
      .prepare('INSERT INTO auth_sessions (token_hash, user_id, created_at, last_seen_at, expires_at) VALUES (?, ?, ?, ?, ?)')
      .run(tokenHash, r.userId, r.createdAt, r.lastSeenAt, r.expiresAt);
  }

  findAuthSession(tokenHash: string): AuthSessionRow | null {
    const row = this.db.prepare('SELECT * FROM auth_sessions WHERE token_hash = ?').get(tokenHash);
    if (!row) return null;
    return { userId: str(row.user_id), createdAt: num(row.created_at), lastSeenAt: num(row.last_seen_at), expiresAt: num(row.expires_at) };
  }

  touchAuthSession(tokenHash: string, lastSeenAt: number): void {
    this.db.prepare('UPDATE auth_sessions SET last_seen_at = ? WHERE token_hash = ?').run(lastSeenAt, tokenHash);
  }

  deleteAuthSession(tokenHash: string): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE token_hash = ?').run(tokenHash);
  }

  createExtensionToken(tokenHash: string, r: ExtensionTokenRow & { createdAt: number }): void {
    this.db
      .prepare('INSERT INTO extension_tokens (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)')
      .run(tokenHash, r.userId, r.createdAt, r.expiresAt);
  }

  findExtensionToken(tokenHash: string): ExtensionTokenRow | null {
    const row = this.db.prepare('SELECT user_id, expires_at FROM extension_tokens WHERE token_hash = ?').get(tokenHash);
    return row ? { userId: str(row.user_id), expiresAt: num(row.expires_at) } : null;
  }

  deleteExtensionToken(tokenHash: string): void {
    this.db.prepare('DELETE FROM extension_tokens WHERE token_hash = ?').run(tokenHash);
  }

  deleteExtensionTokensForUser(userId: string): number {
    return Number(this.db.prepare('DELETE FROM extension_tokens WHERE user_id = ?').run(userId).changes);
  }

  deleteUser(userId: string): boolean {
    return Number(this.db.prepare('DELETE FROM users WHERE id = ?').run(userId).changes) > 0;
  }

  purgeExpired(now: number): void {
    this.db.prepare('DELETE FROM auth_sessions WHERE expires_at <= ?').run(now);
    this.db.prepare('DELETE FROM extension_tokens WHERE expires_at <= ?').run(now);
  }
}

function toUser(row: Record<string, unknown> | undefined): StoredUser | null {
  if (!row) return null;
  return {
    id: str(row.id),
    name: str(row.name),
    email: str(row.email),
    passwordHash: str(row.password_hash),
    createdAt: num(row.created_at),
  };
}
