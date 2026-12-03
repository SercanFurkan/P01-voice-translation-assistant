import { createHash, randomBytes } from 'node:crypto';
import type { IntegrationProvider } from '@p01/shared';

export const STATE_TTL_MS = 10 * 60_000;
export const MAX_STATES_PER_USER = 5;

export const sha256 = (value: string): string => createHash('sha256').update(value).digest('hex');

export interface OAuthStateBinding {
  userId: string;
  /** SHA-256 of the minuvo_session cookie value. */
  loginSessionHash: string;
  provider: IntegrationProvider;
  codeVerifier?: string;
}

interface Entry extends OAuthStateBinding {
  expiresAt: number;
}

/**
 * In-memory OAuth `state` values (ARCHITECTURE §18.4): keyed by the SHA-256 of the state, single use, 10 minute TTL,
 * at most 5 per user (oldest dropped). A restart invalidates pending connects, which is acceptable.
 */
export class OAuthStateStore {
  private readonly entries = new Map<string, Entry>();

  constructor(private readonly now: () => number = Date.now) {}

  /** Creates a state; returns the raw value to send to the provider. */
  create(binding: OAuthStateBinding): string {
    this.sweep();
    const state = randomBytes(32).toString('base64url');
    const mine = [...this.entries.entries()].filter(([, e]) => e.userId === binding.userId);
    // Map keeps insertion order: the first ones are the oldest.
    for (const [key] of mine.slice(0, Math.max(0, mine.length - (MAX_STATES_PER_USER - 1)))) this.entries.delete(key);
    this.entries.set(sha256(state), { ...binding, expiresAt: this.now() + STATE_TTL_MS });
    return state;
  }

  /**
   * Single-use lookup: the entry is deleted whatever happens next. Returns the binding only when the state is known,
   * unexpired, for this provider, and bound to this user and login session.
   */
  consume(state: string, expected: { userId: string; loginSessionHash: string; provider: IntegrationProvider }): OAuthStateBinding | null {
    const key = sha256(state);
    const entry = this.entries.get(key);
    if (!entry) return null;
    this.entries.delete(key);
    if (entry.expiresAt <= this.now()) return null;
    if (entry.provider !== expected.provider || entry.userId !== expected.userId || entry.loginSessionHash !== expected.loginSessionHash) return null;
    const { expiresAt: _expiresAt, ...binding } = entry;
    return binding;
  }

  get size(): number {
    return this.entries.size;
  }

  private sweep(): void {
    const t = this.now();
    for (const [k, e] of this.entries) if (e.expiresAt <= t) this.entries.delete(k);
  }
}
