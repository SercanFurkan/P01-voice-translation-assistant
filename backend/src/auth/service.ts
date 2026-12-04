import { randomUUID } from 'node:crypto';
import type {
  AuthUser,
  ErrorCode,
  ExtensionPairPollResponse,
  ExtensionPairStartResponse,
  ExtensionTokenResponse,
  LoginRequest,
  SignupRequest,
} from '@p01/shared';
import { AppError } from '../errors';
import type { Logger } from '../log';
import { hashPassword, verifyPassword } from './password';
import { ipLimitKey } from '../http/client-ip';
import { FixedWindowLimiter } from './rate-limiter';
import { normalizePairingCode, pairingCode, randomToken, sameDigest, sha256 } from './tokens';
import type { StoredUser, UserStore } from './user-store';

/** AppError with the HTTP status the routes answer with. */
export class AuthError extends AppError {
  constructor(
    readonly status: number,
    code: ErrorCode,
    message: string,
    retryAfterMs?: number,
  ) {
    super(code, message, code === 'RATE_LIMITED', retryAfterMs);
    this.name = 'AuthError';
  }
}

export interface AuthSettings {
  sessionTtlMs: number;
  sessionIdleTtlMs: number;
  extensionTokenTtlMs: number;
  rateLimitMax: number;
  rateLimitIpMax: number;
  rateLimitWindowMs: number;
  /** POST /api/extension/pair per client IP per PAIRING_RATE_LIMIT_WINDOW_MS. Default PAIRING_RATE_LIMIT_IP_MAX_DEFAULT. */
  pairingRateLimitIpMax?: number;
}

export interface AuthServiceDeps {
  store: UserStore;
  settings: AuthSettings;
  log: Logger;
  /** Injected clock (tests). */
  now?: () => number;
  /** Override of the password hasher (tests only; production always uses scrypt with SCRYPT_PARAMS). */
  hasher?: { hash(password: string): Promise<string>; verify(password: string, stored: string): Promise<boolean> };
}

export const PAIRING_TTL_MS = 5 * 60_000;
export const PAIRING_MAX_FAILED_ATTEMPTS = 5;
/** Defaults of the pairing start limits (ARCHITECTURE §21.6). */
export const PAIRING_RATE_LIMIT_IP_MAX_DEFAULT = 10;
export const PAIRING_RATE_LIMIT_WINDOW_MS = 15 * 60_000;
export const MAX_PENDING_PAIRINGS = 2000;
const PAIRING_BUSY_RETRY_MS = 60_000;

interface Pairing {
  codeHash: string;
  pollTokenHash: string;
  expiresAt: number;
  failedAttempts: number;
  approvedUserId: string | null;
}

export interface LoginResult {
  user: AuthUser;
  /** Raw cookie value; only its hash is stored. */
  sessionToken: string;
  expiresAt: number;
}

const publicUser = (u: StoredUser): AuthUser => ({ id: u.id, name: u.name, email: u.email });

/**
 * Accounts, login sessions, extension tokens and pairing (ARCHITECTURE §14).
 * Never logs or returns passwords, hashes, cookie values, tokens or pairing codes.
 */
export class AuthService {
  private readonly store: UserStore;
  private readonly settings: AuthSettings;
  private readonly log: Logger;
  private readonly now: () => number;
  private readonly hasher: NonNullable<AuthServiceDeps['hasher']>;
  /** Login/signup/password re-check per email, and per client IP: separate maps (see FixedWindowLimiter). */
  private readonly limiter: FixedWindowLimiter;
  private readonly ipLimiter: FixedWindowLimiter;
  private readonly pairingLimiter: FixedWindowLimiter;
  private lastPairingCapacityWarnAt = -Infinity;
  private lastPairingLimitWarnAt = -Infinity;
  private readonly pairings = new Map<string, Pairing>();
  private dummyHash: Promise<string> | null = null;

  constructor(deps: AuthServiceDeps) {
    this.store = deps.store;
    this.settings = deps.settings;
    this.log = deps.log;
    this.now = deps.now ?? Date.now;
    this.hasher = deps.hasher ?? { hash: hashPassword, verify: verifyPassword };
    this.limiter = new FixedWindowLimiter(deps.settings.rateLimitWindowMs, this.now);
    this.ipLimiter = new FixedWindowLimiter(deps.settings.rateLimitWindowMs, this.now);
    this.pairingLimiter = new FixedWindowLimiter(PAIRING_RATE_LIMIT_WINDOW_MS, this.now);
  }

  /* ---- accounts ---- */

  /** `input` is already validated and normalized (validate.ts). */
  async signup(input: SignupRequest, ip: string): Promise<LoginResult> {
    this.checkRateLimit(input.email, ip);
    const user: StoredUser = {
      id: randomUUID(),
      name: input.name,
      email: input.email,
      passwordHash: await this.hasher.hash(input.password),
      createdAt: this.now(),
    };
    if (!this.store.createUser(user)) throw new AuthError(409, 'EMAIL_TAKEN', 'An account with this email already exists.');
    this.log.info('account created', { userId: user.id });
    return this.openSession(user);
  }

  async login(input: LoginRequest, ip: string): Promise<LoginResult> {
    this.checkRateLimit(input.email, ip);
    const user = this.store.findUserByEmail(input.email);
    // Unknown email: verify against a dummy hash so both paths take the same time (no account oracle).
    const ok = user
      ? await this.hasher.verify(input.password, user.passwordHash)
      : (await this.hasher.verify(input.password, await this.getDummyHash()), false);
    if (!user || !ok) {
      this.log.info('login rejected');
      throw new AuthError(401, 'INVALID_CREDENTIALS', 'Email or password is incorrect.');
    }
    this.limiter.reset(`email:${input.email}`);
    this.log.info('login', { userId: user.id });
    return this.openSession(user);
  }

  /** Invalidates the login session server-side and revokes every extension token of its user. */
  logout(sessionToken: string | undefined): void {
    if (!sessionToken) return;
    const hash = sha256(sessionToken);
    const row = this.store.findAuthSession(hash);
    this.store.deleteAuthSession(hash);
    if (row) {
      const revoked = this.store.deleteExtensionTokensForUser(row.userId);
      this.log.info('logout', { userId: row.userId, revokedExtensionCredentials: revoked });
    }
  }

  /**
   * Password re-check for a destructive action (ARCHITECTURE §20.12). Uses the login rate limiter (key
   * `email:<email>`): throws AuthError 429 when the limit is hit; a correct password resets the counter.
   */
  async verifyPassword(userId: string, password: string): Promise<boolean> {
    const user = this.store.findUserById(userId);
    if (!user) return false;
    const wait = this.limiter.hit(`email:${user.email}`, this.settings.rateLimitMax);
    if (wait > 0) {
      this.log.warn('auth rate limited', { scope: 'email' });
      throw new AuthError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.', wait);
    }
    const ok = await this.hasher.verify(password, user.passwordHash);
    if (ok) this.limiter.reset(`email:${user.email}`);
    return ok;
  }

  /** Public account data for the data export, or null. */
  accountOf(userId: string): { id: string; name: string; email: string; createdAt: number } | null {
    const u = this.store.findUserById(userId);
    return u ? { id: u.id, name: u.name, email: u.email, createdAt: u.createdAt } : null;
  }

  /** Deletes the account and (by cascade) everything that hangs on it. Returns false if it did not exist. */
  deleteUser(userId: string): boolean {
    // The caller (AccountService) logs `account deleted` with the meeting count.
    return this.store.deleteUser(userId);
  }

  /** Display name of an account (email footer), or null. */
  nameOf(userId: string): string | null {
    return this.store.findUserById(userId)?.name ?? null;
  }

  /** The user of a session cookie value, or null (unknown, idle too long, or past its absolute expiry). */
  userFromSession(sessionToken: string | undefined): AuthUser | null {
    if (!sessionToken) return null;
    const hash = sha256(sessionToken);
    const row = this.store.findAuthSession(hash);
    if (!row) return null;
    const t = this.now();
    if (t >= row.expiresAt || t - row.lastSeenAt >= this.settings.sessionIdleTtlMs) {
      this.store.deleteAuthSession(hash);
      return null;
    }
    const user = this.store.findUserById(row.userId);
    if (!user) return null;
    // Sliding idle window; write at most once a minute.
    if (t - row.lastSeenAt >= 60_000) this.store.touchAuthSession(hash, t);
    return publicUser(user);
  }

  /* ---- extension tokens ---- */

  issueExtensionToken(userId: string): ExtensionTokenResponse {
    const token = randomToken();
    const t = this.now();
    const expiresAt = t + this.settings.extensionTokenTtlMs;
    this.store.createExtensionToken(sha256(token), { userId, createdAt: t, expiresAt });
    this.log.info('extension token issued', { userId });
    return { token, expiresAt: new Date(expiresAt).toISOString() };
  }

  /** Throws AuthError 401 UNAUTHENTICATED (unknown/revoked) or TOKEN_EXPIRED. */
  verifyExtensionToken(token: string): AuthUser {
    const hash = sha256(token);
    const row = this.store.findExtensionToken(hash);
    if (!row) throw new AuthError(401, 'UNAUTHENTICATED', 'Extension token is not valid.');
    if (this.now() >= row.expiresAt) {
      this.store.deleteExtensionToken(hash);
      throw new AuthError(401, 'TOKEN_EXPIRED', 'Extension token has expired. Pair the extension again.');
    }
    const user = this.store.findUserById(row.userId);
    if (!user) throw new AuthError(401, 'UNAUTHENTICATED', 'Extension token is not valid.');
    return publicUser(user);
  }

  revokeExtensionToken(token: string): void {
    this.store.deleteExtensionToken(sha256(token));
  }

  /* ---- pairing (extension without a cookie) ---- */

  /** `ip` is the client IP of the request; without it the per-IP limit is skipped (internal callers, tests). */
  startPairing(ip?: string): ExtensionPairStartResponse {
    if (ip !== undefined) {
      const wait = this.pairingLimiter.hit(`ip:${ipLimitKey(ip)}`, this.settings.pairingRateLimitIpMax ?? PAIRING_RATE_LIMIT_IP_MAX_DEFAULT);
      if (wait > 0) {
        const t = this.now();
        if (t - this.lastPairingLimitWarnAt >= 60_000) {
          this.lastPairingLimitWarnAt = t;
          this.log.warn('pairing rate limited', { scope: 'ip' });
        }
        throw new AuthError(429, 'RATE_LIMITED', 'Too many pairing attempts. Try again later.', wait);
      }
    }
    this.prunePairings();
    if (this.pairings.size >= MAX_PENDING_PAIRINGS) {
      const t = this.now();
      if (t - this.lastPairingCapacityWarnAt >= 60_000) {
        this.lastPairingCapacityWarnAt = t;
        this.log.warn('pairing capacity reached');
      }
      throw new AuthError(429, 'RATE_LIMITED', 'Pairing is busy. Try again in a minute.', PAIRING_BUSY_RETRY_MS);
    }
    const pairingId = randomUUID();
    const code = pairingCode();
    const pollToken = randomToken();
    const expiresAt = this.now() + PAIRING_TTL_MS;
    this.pairings.set(pairingId, { codeHash: sha256(code), pollTokenHash: sha256(pollToken), expiresAt, failedAttempts: 0, approvedUserId: null });
    return { pairingId, code, pollToken, expiresAt: new Date(expiresAt).toISOString() };
  }

  /**
   * The logged-in user confirms the code shown by the extension. Errors: 404 NOT_FOUND (unknown/expired/locked),
   * 409 INVALID_STATE (already used), 400 INVALID_CREDENTIALS (wrong code; the 5th wrong code locks the pairing).
   */
  claimPairing(userId: string, pairingId: string, code: string): void {
    const p = this.livePairing(pairingId);
    if (!p) throw new AuthError(404, 'NOT_FOUND', 'Pairing not found or expired. Start pairing again in the extension.');
    if (p.approvedUserId !== null) throw new AuthError(409, 'INVALID_STATE', 'This pairing code was already used.');
    if (!sameDigest(sha256(normalizePairingCode(code)), p.codeHash)) {
      p.failedAttempts++;
      if (p.failedAttempts >= PAIRING_MAX_FAILED_ATTEMPTS) {
        this.pairings.delete(pairingId);
        this.log.warn('pairing locked after failed attempts', { userId });
      }
      throw new AuthError(400, 'INVALID_CREDENTIALS', 'The pairing code is incorrect.');
    }
    p.approvedUserId = userId;
    this.log.info('pairing approved', { userId });
  }

  /** Polled by the extension. An approved pairing hands out one token and is then gone. */
  pollPairing(pairingId: string, pollToken: string | undefined): ExtensionPairPollResponse {
    const p = this.livePairing(pairingId);
    if (!p || !pollToken || !sameDigest(sha256(pollToken), p.pollTokenHash)) {
      throw new AuthError(404, 'NOT_FOUND', 'Pairing not found or expired.');
    }
    if (p.approvedUserId === null) return { status: 'pending', expiresAt: new Date(p.expiresAt).toISOString() };
    this.pairings.delete(pairingId);
    return { status: 'approved', ...this.issueExtensionToken(p.approvedUserId) };
  }

  /* ---- internals ---- */

  private openSession(user: StoredUser): LoginResult {
    const sessionToken = randomToken();
    const t = this.now();
    const expiresAt = t + this.settings.sessionTtlMs;
    this.store.createAuthSession(sha256(sessionToken), { userId: user.id, createdAt: t, lastSeenAt: t, expiresAt });
    this.store.purgeExpired(t);
    return { user: publicUser(user), sessionToken, expiresAt };
  }

  /**
   * IP first: a request over its IP limit never reaches the email map, so one IP bucket can create at most
   * rateLimitIpMax email windows per window. Email-limited requests still count against the IP.
   */
  private checkRateLimit(email: string, ip: string): void {
    const byIp = this.ipLimiter.hit(ipLimitKey(ip), this.settings.rateLimitIpMax);
    const wait = byIp > 0 ? byIp : this.limiter.hit(`email:${email}`, this.settings.rateLimitMax);
    if (wait > 0) {
      this.log.warn('auth rate limited', { scope: byIp > 0 ? 'ip' : 'email' });
      throw new AuthError(429, 'RATE_LIMITED', 'Too many attempts. Try again later.', wait);
    }
  }

  private getDummyHash(): Promise<string> {
    this.dummyHash ??= this.hasher.hash(randomToken());
    return this.dummyHash;
  }

  private livePairing(id: string): Pairing | null {
    const p = this.pairings.get(id);
    if (!p) return null;
    if (this.now() >= p.expiresAt) {
      this.pairings.delete(id);
      return null;
    }
    return p;
  }

  private prunePairings(): void {
    const t = this.now();
    for (const [id, p] of this.pairings) if (t >= p.expiresAt) this.pairings.delete(id);
  }
}
