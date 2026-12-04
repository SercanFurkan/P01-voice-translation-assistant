import { afterEach, describe, expect, it } from 'vitest';
import { AuthError, AuthService, MAX_PENDING_PAIRINGS, PAIRING_MAX_FAILED_ATTEMPTS, PAIRING_RATE_LIMIT_WINDOW_MS, PAIRING_TTL_MS, type AuthSettings } from '../src/auth/service';
import { FixedWindowLimiter } from '../src/auth/rate-limiter';
import { SqliteUserStore } from '../src/auth/user-store';
import { openDatabase, type Database } from '../src/db/database';
import { createLogger, silentLogger } from '../src/log';

const HOUR = 3_600_000;
const SETTINGS: AuthSettings = {
  sessionTtlMs: 30 * 24 * HOUR,
  sessionIdleTtlMs: 7 * 24 * HOUR,
  extensionTokenTtlMs: 12 * HOUR,
  rateLimitMax: 3,
  rateLimitIpMax: 5,
  rateLimitWindowMs: 60_000,
};

/** Fast, deterministic stand-in for scrypt (the real one is covered in auth-password.test.ts). */
const fakeHasher = {
  hash: async (p: string) => `fake$${p}`,
  verify: async (p: string, stored: string) => stored === `fake$${p}`,
};

const dbs: Database[] = [];
afterEach(() => {
  for (const db of dbs.splice(0)) db.close();
});

function setup(settings: Partial<AuthSettings> = {}, lines?: string[]) {
  const clock = { t: Date.UTC(2026, 11, 2, 12) };
  const db = openDatabase(':memory:');
  dbs.push(db);
  const auth = new AuthService({
    store: new SqliteUserStore(db),
    settings: { ...SETTINGS, ...settings },
    log: lines ? createLogger({ level: 'debug', sink: (l) => lines.push(l) }) : silentLogger,
    now: () => clock.t,
    hasher: fakeHasher,
  });
  return { auth, clock };
}

const ANA = { name: 'Ana', email: 'ana@example.com', password: 'password-1' };

async function expectAuthError(p: Promise<unknown> | (() => unknown), status: number, code: string) {
  let err: unknown;
  try {
    await (typeof p === 'function' ? p() : p);
  } catch (e) {
    err = e;
  }
  expect(err).toBeInstanceOf(AuthError);
  expect((err as AuthError).status).toBe(status);
  expect((err as AuthError).code).toBe(code);
  return err as AuthError;
}

describe('accounts', () => {
  it('signs up, logs in and resolves the session cookie', async () => {
    const { auth } = setup();
    const signed = await auth.signup(ANA, '1.1.1.1');
    expect(signed.user).toEqual({ id: expect.any(String), name: 'Ana', email: 'ana@example.com' });
    expect(auth.userFromSession(signed.sessionToken)).toEqual(signed.user);
    const logged = await auth.login({ email: ANA.email, password: ANA.password }, '1.1.1.1');
    expect(logged.user).toEqual(signed.user);
    expect(logged.sessionToken).not.toBe(signed.sessionToken);
  });

  it('rejects a duplicate email with 409 EMAIL_TAKEN', async () => {
    const { auth } = setup();
    await auth.signup(ANA, '1.1.1.1');
    await expectAuthError(auth.signup({ ...ANA, name: 'Other' }, '1.1.1.2'), 409, 'EMAIL_TAKEN');
  });

  it('answers an unknown email and a wrong password identically', async () => {
    const { auth } = setup();
    await auth.signup(ANA, '1.1.1.1');
    const a = await expectAuthError(auth.login({ email: 'nobody@example.com', password: 'whatever1' }, '1.1.1.1'), 401, 'INVALID_CREDENTIALS');
    const b = await expectAuthError(auth.login({ email: ANA.email, password: 'wrong-pass' }, '1.1.1.1'), 401, 'INVALID_CREDENTIALS');
    expect(a.message).toBe(b.message);
  });

  it('runs the hasher on the unknown-email path too (no timing oracle)', async () => {
    const calls: string[] = [];
    const db = openDatabase(':memory:');
    dbs.push(db);
    const auth = new AuthService({
      store: new SqliteUserStore(db),
      settings: SETTINGS,
      log: silentLogger,
      hasher: {
        hash: async (p) => (calls.push('hash'), `fake$${p}`),
        verify: async (p, s) => (calls.push('verify'), s === `fake$${p}`),
      },
    });
    await expectAuthError(auth.login({ email: 'nobody@example.com', password: 'whatever1' }, 'ip'), 401, 'INVALID_CREDENTIALS');
    expect(calls).toContain('verify');
  });

  it('expires login sessions after the idle time and after the absolute lifetime', async () => {
    const { auth, clock } = setup();
    const { sessionToken } = await auth.signup(ANA, 'ip');
    clock.t += SETTINGS.sessionIdleTtlMs - 1000;
    expect(auth.userFromSession(sessionToken)).not.toBeNull(); // touches last_seen_at
    clock.t += SETTINGS.sessionIdleTtlMs - 1000;
    expect(auth.userFromSession(sessionToken)).not.toBeNull();
    clock.t += SETTINGS.sessionIdleTtlMs;
    expect(auth.userFromSession(sessionToken)).toBeNull();

    const again = await auth.login({ email: ANA.email, password: ANA.password }, 'ip');
    for (let i = 0; i < 6; i++) {
      clock.t += 5 * 24 * HOUR;
      auth.userFromSession(again.sessionToken);
    }
    expect(auth.userFromSession(again.sessionToken)).toBeNull(); // 30 days passed although never idle
  });

  it('logout invalidates the session server-side', async () => {
    const { auth } = setup();
    const { sessionToken } = await auth.signup(ANA, 'ip');
    auth.logout(sessionToken);
    expect(auth.userFromSession(sessionToken)).toBeNull();
    expect(() => auth.logout(sessionToken)).not.toThrow();
    expect(() => auth.logout(undefined)).not.toThrow();
  });
});

describe('rate limits (fixed window, fake clock)', () => {
  it('limits attempts per email and answers 429 RATE_LIMITED with a retry time', async () => {
    const { auth, clock } = setup();
    await auth.signup(ANA, 'ip-0'); // attempt 1 for this email
    for (let i = 0; i < 2; i++) {
      await expectAuthError(auth.login({ email: ANA.email, password: 'nope-nope' }, `ip-${i}`), 401, 'INVALID_CREDENTIALS');
    }
    const limited = await expectAuthError(auth.login({ email: ANA.email, password: ANA.password }, 'ip-9'), 429, 'RATE_LIMITED');
    expect(limited.retryable).toBe(true);
    expect(limited.retryAfterMs).toBeGreaterThan(0);
    expect(limited.retryAfterMs).toBeLessThanOrEqual(60_000);
    clock.t += 60_000;
    await expect(auth.login({ email: ANA.email, password: ANA.password }, 'ip-9')).resolves.toBeTruthy();
  });

  it('limits attempts per IP across emails', async () => {
    const { auth } = setup();
    for (let i = 0; i < 5; i++) {
      await expectAuthError(auth.login({ email: `u${i}@example.com`, password: 'whatever1' }, 'same-ip'), 401, 'INVALID_CREDENTIALS');
    }
    await expectAuthError(auth.login({ email: 'u9@example.com', password: 'whatever1' }, 'same-ip'), 429, 'RATE_LIMITED');
  });

  it('a successful login resets the per-email counter', async () => {
    const { auth } = setup({ rateLimitIpMax: 100 });
    await auth.signup(ANA, 'ip');
    await auth.login({ email: ANA.email, password: ANA.password }, 'ip'); // resets the email counter
    for (let round = 0; round < 3; round++) {
      await expectAuthError(auth.login({ email: ANA.email, password: 'nope-nope' }, 'ip'), 401, 'INVALID_CREDENTIALS');
      await expectAuthError(auth.login({ email: ANA.email, password: 'nope-nope' }, 'ip'), 401, 'INVALID_CREDENTIALS');
      await expect(auth.login({ email: ANA.email, password: ANA.password }, 'ip')).resolves.toBeTruthy();
    }
  });

  it('also limits signup', async () => {
    const { auth } = setup();
    for (let i = 0; i < 5; i++) await auth.signup({ ...ANA, email: `a${i}@example.com` }, 'ip');
    await expectAuthError(auth.signup({ ...ANA, email: 'z@example.com' }, 'ip'), 429, 'RATE_LIMITED');
  });
});

describe('extension tokens', () => {
  it('issues opaque tokens that resolve to their user', async () => {
    const { auth } = setup();
    const { user } = await auth.signup(ANA, 'ip');
    const issued = auth.issueExtensionToken(user.id);
    expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Date.parse(issued.expiresAt) - Date.UTC(2026, 11, 2, 12)).toBe(12 * HOUR);
    expect(auth.verifyExtensionToken(issued.token)).toEqual(user);
  });

  it('expire after their TTL (TOKEN_EXPIRED) and are unknown afterwards', async () => {
    const { auth, clock } = setup();
    const { user } = await auth.signup(ANA, 'ip');
    const { token } = auth.issueExtensionToken(user.id);
    clock.t += 12 * HOUR - 1;
    expect(auth.verifyExtensionToken(token).id).toBe(user.id);
    clock.t += 1;
    await expectAuthError(() => auth.verifyExtensionToken(token), 401, 'TOKEN_EXPIRED');
    await expectAuthError(() => auth.verifyExtensionToken(token), 401, 'UNAUTHENTICATED');
  });

  it('can be revoked one by one', async () => {
    const { auth } = setup();
    const { user } = await auth.signup(ANA, 'ip');
    const a = auth.issueExtensionToken(user.id);
    const b = auth.issueExtensionToken(user.id);
    auth.revokeExtensionToken(a.token);
    await expectAuthError(() => auth.verifyExtensionToken(a.token), 401, 'UNAUTHENTICATED');
    expect(auth.verifyExtensionToken(b.token).id).toBe(user.id);
  });

  it('web logout revokes every extension token of that user only', async () => {
    const { auth } = setup();
    const ana = await auth.signup(ANA, 'ip');
    const ben = await auth.signup({ name: 'Ben', email: 'ben@example.com', password: 'password-2' }, 'ip');
    const anaTokens = [auth.issueExtensionToken(ana.user.id), auth.issueExtensionToken(ana.user.id)];
    const benToken = auth.issueExtensionToken(ben.user.id);
    auth.logout(ana.sessionToken);
    for (const t of anaTokens) await expectAuthError(() => auth.verifyExtensionToken(t.token), 401, 'UNAUTHENTICATED');
    expect(auth.verifyExtensionToken(benToken.token).id).toBe(ben.user.id);
  });

  it('rejects unknown tokens', () => {
    const { auth } = setup();
    expect(() => auth.verifyExtensionToken('made-up')).toThrow(AuthError);
  });
});

describe('pairing', () => {
  it('pending → claimed with the right code → one token for the extension', async () => {
    const { auth } = setup();
    const { user } = await auth.signup(ANA, 'ip');
    const p = auth.startPairing();
    expect(p.code).toMatch(/^[A-HJ-NP-Z2-9]{6}$/);
    expect(auth.pollPairing(p.pairingId, p.pollToken)).toEqual({ status: 'pending', expiresAt: p.expiresAt });
    auth.claimPairing(user.id, p.pairingId, ` ${p.code.toLowerCase()} `);
    const approved = auth.pollPairing(p.pairingId, p.pollToken);
    expect(approved.status).toBe('approved');
    if (approved.status !== 'approved') return;
    expect(auth.verifyExtensionToken(approved.token).id).toBe(user.id);
    // Single delivery: the pairing is gone after the token was handed out.
    await expectAuthError(() => auth.pollPairing(p.pairingId, p.pollToken), 404, 'NOT_FOUND');
  });

  it('polling needs the poll token', async () => {
    const { auth } = setup();
    const p = auth.startPairing();
    await expectAuthError(() => auth.pollPairing(p.pairingId, undefined), 404, 'NOT_FOUND');
    await expectAuthError(() => auth.pollPairing(p.pairingId, 'wrong'), 404, 'NOT_FOUND');
  });

  it('rejects a wrong code with 400 INVALID_CREDENTIALS', async () => {
    const { auth } = setup();
    const { user } = await auth.signup(ANA, 'ip');
    const p = auth.startPairing();
    const wrong = p.code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA';
    await expectAuthError(() => auth.claimPairing(user.id, p.pairingId, wrong), 400, 'INVALID_CREDENTIALS');
    auth.claimPairing(user.id, p.pairingId, p.code); // still usable after one mistake
  });

  it('rejects a reused code with 409 INVALID_STATE', async () => {
    const { auth } = setup();
    const { user } = await auth.signup(ANA, 'ip');
    const p = auth.startPairing();
    auth.claimPairing(user.id, p.pairingId, p.code);
    await expectAuthError(() => auth.claimPairing(user.id, p.pairingId, p.code), 409, 'INVALID_STATE');
  });

  it('expires after 5 minutes', async () => {
    const { auth, clock } = setup();
    const { user } = await auth.signup(ANA, 'ip');
    const p = auth.startPairing();
    expect(PAIRING_TTL_MS).toBe(5 * 60_000);
    clock.t += PAIRING_TTL_MS;
    await expectAuthError(() => auth.claimPairing(user.id, p.pairingId, p.code), 404, 'NOT_FOUND');
    await expectAuthError(() => auth.pollPairing(p.pairingId, p.pollToken), 404, 'NOT_FOUND');
  });

  it('locks after 5 wrong codes, even for the right code afterwards', async () => {
    const { auth } = setup();
    const { user } = await auth.signup(ANA, 'ip');
    const p = auth.startPairing();
    const wrong = p.code === 'AAAAAA' ? 'BBBBBB' : 'AAAAAA';
    expect(PAIRING_MAX_FAILED_ATTEMPTS).toBe(5);
    for (let i = 0; i < 5; i++) await expectAuthError(() => auth.claimPairing(user.id, p.pairingId, wrong), 400, 'INVALID_CREDENTIALS');
    await expectAuthError(() => auth.claimPairing(user.id, p.pairingId, p.code), 404, 'NOT_FOUND');
    await expectAuthError(() => auth.pollPairing(p.pairingId, p.pollToken), 404, 'NOT_FOUND');
  });
});

describe('verifyPassword and deleteUser (ARCHITECTURE §20.12)', () => {
  it('true for the right password, false for a wrong one or an unknown user', async () => {
    const { auth } = setup();
    const { user } = await auth.signup(ANA, '1.1.1.1');
    expect(await auth.verifyPassword(user.id, ANA.password)).toBe(true);
    expect(await auth.verifyPassword(user.id, 'nope-nope-1')).toBe(false);
    expect(await auth.verifyPassword('no-such-user', ANA.password)).toBe(false);
  });

  it('counts attempts on the login limiter (key email:<email>): 429 with the wait, window resets', async () => {
    const { auth, clock } = setup({ rateLimitMax: 3 });
    const { user } = await auth.signup(ANA, '1.1.1.1'); // signup itself used 1 of 3
    expect(await auth.verifyPassword(user.id, 'bad-1')).toBe(false);
    expect(await auth.verifyPassword(user.id, 'bad-2')).toBe(false);
    const err = await expectAuthError(auth.verifyPassword(user.id, ANA.password), 429, 'RATE_LIMITED');
    expect(err.retryAfterMs).toBeGreaterThan(0);
    clock.t += 61_000;
    expect(await auth.verifyPassword(user.id, ANA.password)).toBe(true);
  });

  it('a correct password resets the counter', async () => {
    const { auth } = setup({ rateLimitMax: 3 });
    const { user } = await auth.signup(ANA, '1.1.1.1');
    expect(await auth.verifyPassword(user.id, 'bad-1')).toBe(false);
    expect(await auth.verifyPassword(user.id, ANA.password)).toBe(true);
    for (let i = 0; i < 3; i++) expect(await auth.verifyPassword(user.id, 'bad')).toBe(false);
  });

  it('deleteUser removes the account with its login sessions and extension tokens', async () => {
    const { auth } = setup();
    const signed = await auth.signup(ANA, '1.1.1.1');
    const ext = auth.issueExtensionToken(signed.user.id);
    expect(auth.accountOf(signed.user.id)).toMatchObject({ email: ANA.email, name: 'Ana' });
    expect(auth.deleteUser(signed.user.id)).toBe(true);
    expect(auth.accountOf(signed.user.id)).toBeNull();
    expect(auth.userFromSession(signed.sessionToken)).toBeNull();
    expect(() => auth.verifyExtensionToken(ext.token)).toThrow(AuthError);
    await expectAuthError(auth.login({ email: ANA.email, password: ANA.password }, '2.2.2.2'), 401, 'INVALID_CREDENTIALS');
    expect(auth.deleteUser(signed.user.id)).toBe(false);
  });
});

describe('pairing start limits (ARCHITECTURE §21.6)', () => {
  it('the 11th start from one IP within 15 minutes is RATE_LIMITED with retryAfterMs; other IPs are unaffected', async () => {
    const { auth } = setup();
    for (let i = 0; i < 10; i++) auth.startPairing('203.0.113.1');
    const err = await expectAuthError(() => auth.startPairing('203.0.113.1'), 429, 'RATE_LIMITED');
    expect(err.retryAfterMs).toBeGreaterThan(0);
    expect(err.retryAfterMs).toBeLessThanOrEqual(PAIRING_RATE_LIMIT_WINDOW_MS);
    expect(auth.startPairing('203.0.113.2').pairingId).toBeTruthy();
  });

  it('the window resets on the clock', async () => {
    const { auth, clock } = setup();
    for (let i = 0; i < 10; i++) auth.startPairing('203.0.113.1');
    await expectAuthError(() => auth.startPairing('203.0.113.1'), 429, 'RATE_LIMITED');
    clock.t += PAIRING_RATE_LIMIT_WINDOW_MS + 1;
    expect(auth.startPairing('203.0.113.1').pairingId).toBeTruthy();
  });

  it('honours pairingRateLimitIpMax', async () => {
    const { auth } = setup({ pairingRateLimitIpMax: 2 });
    auth.startPairing('203.0.113.1');
    auth.startPairing('203.0.113.1');
    await expectAuthError(() => auth.startPairing('203.0.113.1'), 429, 'RATE_LIMITED');
  });

  it('counts an IPv6 /64 as one client', async () => {
    const { auth } = setup({ pairingRateLimitIpMax: 2 });
    auth.startPairing('2001:db8:1:2::1');
    auth.startPairing('2001:db8:1:2:ffff::9');
    await expectAuthError(() => auth.startPairing('2001:db8:1:2::5'), 429, 'RATE_LIMITED');
    expect(auth.startPairing('2001:db8:1:3::1').pairingId).toBeTruthy();
  });

  it('without an IP the per-IP limit is skipped', () => {
    const { auth } = setup({ pairingRateLimitIpMax: 1 });
    for (let i = 0; i < 5; i++) auth.startPairing();
  });

  it('caps pending pairings at 2000 with retryAfterMs 60000, after pruning expired ones', async () => {
    const lines: string[] = [];
    const { auth, clock } = setup({}, lines);
    for (let i = 0; i < MAX_PENDING_PAIRINGS; i++) auth.startPairing();
    const err = await expectAuthError(() => auth.startPairing(), 429, 'RATE_LIMITED');
    expect(err.retryAfterMs).toBe(60_000);
    expect(err.message).toContain('Pairing is busy');
    // Capacity warning at most once per minute.
    await expectAuthError(() => auth.startPairing(), 429, 'RATE_LIMITED');
    expect(lines.filter((l) => l.includes('pairing capacity reached')).length).toBe(1);
    clock.t += 61_000;
    await expectAuthError(() => auth.startPairing(), 429, 'RATE_LIMITED');
    expect(lines.filter((l) => l.includes('pairing capacity reached')).length).toBe(2);
    // Expired pairings are pruned, which frees capacity.
    clock.t += PAIRING_TTL_MS;
    expect(auth.startPairing().pairingId).toBeTruthy();
  });

  it('logs neither the IP nor any code', async () => {
    const lines: string[] = [];
    const { auth } = setup({ pairingRateLimitIpMax: 1 }, lines);
    const first = auth.startPairing('203.0.113.77');
    await expectAuthError(() => auth.startPairing('203.0.113.77'), 429, 'RATE_LIMITED');
    const out = lines.join('\n');
    expect(out).toContain('pairing rate limited');
    expect(out).not.toContain('203.0.113.77');
    expect(out).not.toContain(first.code);
    expect(out).not.toContain(first.pollToken);
  });
});

describe('login/signup IP limit buckets', () => {
  it('addresses of one IPv6 /64 share a bucket; another /64 does not', async () => {
    const { auth } = setup({ rateLimitMax: 100, rateLimitIpMax: 2 });
    await auth.signup({ ...ANA, email: 'a1@example.com' }, '2001:db8:1:2::1');
    await auth.signup({ ...ANA, email: 'a2@example.com' }, '2001:db8:1:2:ffff::2');
    await expectAuthError(auth.signup({ ...ANA, email: 'a3@example.com' }, '2001:db8:1:2:abcd::3'), 429, 'RATE_LIMITED');
    await auth.signup({ ...ANA, email: 'a4@example.com' }, '2001:db8:1:3::1');
  });
});

describe('login/signup limiter wiring (limiter itself: rate-limiter.test.ts)', () => {
  type Limiters = { limiter: FixedWindowLimiter; ipLimiter: FixedWindowLimiter };
  const limiters = (auth: AuthService) => auth as unknown as Limiters;
  const tracked = (l: FixedWindowLimiter) => l.stats().fresh + l.stats().protected;

  it('checks the IP first: an IP over its limit creates no email windows', async () => {
    const { auth } = setup({ rateLimitMax: 100, rateLimitIpMax: 5 });
    for (let i = 0; i < 5; i++) {
      await expectAuthError(auth.login({ email: `u${i}@example.com`, password: 'whatever1' }, '198.51.100.7'), 401, 'INVALID_CREDENTIALS');
    }
    for (let i = 5; i < 200; i++) {
      await expectAuthError(auth.login({ email: `u${i}@example.com`, password: 'whatever1' }, '198.51.100.7'), 429, 'RATE_LIMITED');
    }
    expect(tracked(limiters(auth).limiter)).toBe(5);
    expect(tracked(limiters(auth).ipLimiter)).toBe(1);
  });

  it('email-limited attempts still count against the IP', async () => {
    const { auth } = setup({ rateLimitMax: 2, rateLimitIpMax: 4 });
    for (let i = 0; i < 2; i++) {
      await expectAuthError(auth.login({ email: ANA.email, password: 'nope-nope' }, '198.51.100.8'), 401, 'INVALID_CREDENTIALS');
    }
    for (let i = 0; i < 2; i++) {
      await expectAuthError(auth.login({ email: ANA.email, password: 'nope-nope' }, '198.51.100.8'), 429, 'RATE_LIMITED');
    }
    // 4 hits on this IP: another email from it is now limited by the IP.
    await expectAuthError(auth.login({ email: 'other@example.com', password: 'nope-nope' }, '198.51.100.8'), 429, 'RATE_LIMITED');
  });

  it('logs which limit was hit, without the email or the IP', async () => {
    const lines: string[] = [];
    const { auth } = setup({ rateLimitMax: 1, rateLimitIpMax: 100 }, lines);
    await expectAuthError(auth.login({ email: ANA.email, password: 'nope-nope' }, '198.51.100.9'), 401, 'INVALID_CREDENTIALS');
    await expectAuthError(auth.login({ email: ANA.email, password: 'nope-nope' }, '198.51.100.9'), 429, 'RATE_LIMITED');
    const out = lines.join('\n');
    expect(out).toContain('"scope":"email"');
    expect(out).not.toContain(ANA.email);
    expect(out).not.toContain('198.51.100.9');
  });

  it('a flood of single logins from many IPv6 /64s and emails neither locks out new users nor lifts a victim limit', async () => {
    const { auth } = setup({ rateLimitMax: 3, rateLimitIpMax: 50 });
    await auth.signup(ANA, '198.51.100.1'); // victim email: attempt 1
    for (let i = 0; i < 2; i++) {
      await expectAuthError(auth.login({ email: ANA.email, password: 'nope-nope' }, `198.51.100.${2 + i}`), 401, 'INVALID_CREDENTIALS');
    }
    for (let i = 0; i < 3000; i++) {
      await expectAuthError(auth.login({ email: `junk${i}@example.com`, password: 'whatever1' }, `2001:db8:${i.toString(16)}::1`), 401, 'INVALID_CREDENTIALS');
    }
    await expectAuthError(auth.login({ email: ANA.email, password: ANA.password }, '198.51.100.99'), 429, 'RATE_LIMITED');
    for (let i = 0; i < 20; i++) await auth.signup({ ...ANA, email: `new${i}@example.com` }, `203.0.113.${i}`);
  });

  it('login email and IP keys live in separate maps', async () => {
    const { auth } = setup({ rateLimitMax: 100, rateLimitIpMax: 2 });
    // An IP key that looks like an email key must not collide with it.
    await auth.signup({ ...ANA, email: 'x@example.com' }, '1.1.1.1');
    await auth.signup({ ...ANA, email: 'y@example.com' }, '1.1.1.1');
    await expectAuthError(auth.signup({ ...ANA, email: 'z@example.com' }, '1.1.1.1'), 429, 'RATE_LIMITED');
  });

  it('pairing: an IP at its limit stays limited after starts from 3 000 other IPs', async () => {
    const { auth } = setup({ pairingRateLimitIpMax: 2 });
    auth.startPairing('203.0.113.50');
    auth.startPairing('203.0.113.50');
    for (let i = 0; i < 3000; i++) {
      try {
        auth.startPairing(`2001:db8:${i.toString(16)}::1`);
      } catch (e) {
        expect((e as AuthError).code).toBe('RATE_LIMITED'); // "busy" once MAX_PENDING_PAIRINGS is reached
      }
    }
    const err = await expectAuthError(() => auth.startPairing('203.0.113.50'), 429, 'RATE_LIMITED');
    expect(err.message).toContain('Too many pairing attempts');
  });

  it('warns about the pairing limit at most once per minute', async () => {
    const lines: string[] = [];
    const { auth, clock } = setup({ pairingRateLimitIpMax: 1 }, lines);
    auth.startPairing('203.0.113.5');
    for (let i = 0; i < 4; i++) await expectAuthError(() => auth.startPairing('203.0.113.5'), 429, 'RATE_LIMITED');
    expect(lines.filter((l) => l.includes('pairing rate limited')).length).toBe(1);
    clock.t += 61_000;
    for (let i = 0; i < 2; i++) await expectAuthError(() => auth.startPairing('203.0.113.5'), 429, 'RATE_LIMITED');
    expect(lines.filter((l) => l.includes('pairing rate limited')).length).toBe(2);
  });
});
