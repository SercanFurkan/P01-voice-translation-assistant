import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, AuthUserResponse, ExtensionPairPollResponse, ExtensionPairStartResponse, ExtensionTokenResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { BODY_ERROR_LINGER_MS } from '../src/http/body';
import { createLogger } from '../src/log';
import { startTestApp } from './helpers/app';
import { cookieOf, post, signup } from './helpers/auth';

const apps: RunningApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

async function boot(env: Record<string, string> = {}, logLines?: string[]) {
  const logger = logLines ? createLogger({ level: 'debug', sink: (l) => logLines.push(l) }) : undefined;
  const app = await startTestApp(env, undefined, logger ? { logger } : {});
  apps.push(app);
  return app;
}

const errorCode = async (res: Response) => ((await res.json()) as ApiErrorResponse).error.code;

describe('POST /api/auth/signup', () => {
  it('201 with the user and an HttpOnly; SameSite=Lax; Path=/ session cookie', async () => {
    const app = await boot();
    const res = await post(`${app.url}/api/auth/signup`, { name: ' Ana ', email: ' Ana@Example.com ', password: 'password-123' });
    expect(res.status).toBe(201);
    const body = (await res.json()) as AuthUserResponse;
    expect(body).toEqual({ user: { id: expect.any(String), name: 'Ana', email: 'ana@example.com' } });
    const cookie = res.headers.get('set-cookie')!;
    expect(cookie).toMatch(/^minuvo_session=[A-Za-z0-9_-]{43}; HttpOnly; SameSite=Lax; Path=\/; Max-Age=\d+$/);
    expect(cookie).not.toContain('Secure');
    expect(JSON.stringify(body)).not.toMatch(/password|hash/i);
  });

  it('adds Secure when PUBLIC_BASE_URL is https', async () => {
    const app = await boot({ PUBLIC_BASE_URL: 'https://minuvo.example' });
    const res = await post(`${app.url}/api/auth/signup`, { name: 'Ana', email: 'ana@example.com', password: 'password-123' });
    expect(res.headers.get('set-cookie')).toMatch(/; Secure$/);
  });

  const badSignups: Array<[unknown, string]> = [
    [{ email: 'ana@example.com', password: 'password-123' }, 'missing name'],
    [{ name: '   ', email: 'ana@example.com', password: 'password-123' }, 'blank name'],
    [{ name: 'Ana', email: 'not-an-email', password: 'password-123' }, 'bad email'],
    [{ name: 'Ana', email: 'ana@example.com', password: 'short' }, 'short password'],
    ['{not json', 'invalid JSON'],
    [[], 'not an object'],
  ];
  it.each(badSignups)('400 INVALID_MESSAGE for %j (%s)', async (body) => {
    const app = await boot();
    const res = await post(`${app.url}/api/auth/signup`, body);
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('INVALID_MESSAGE');
  });

  it('409 EMAIL_TAKEN for the same email in another case/spacing', async () => {
    const app = await boot();
    await signup(app.url, 'Ana', 'ana@example.com');
    const res = await post(`${app.url}/api/auth/signup`, { name: 'Ana 2', email: ' ANA@example.com', password: 'password-456' });
    expect(res.status).toBe(409);
    expect(await errorCode(res)).toBe('EMAIL_TAKEN');
  });

  it('415 without a JSON content type', async () => {
    const app = await boot();
    const res = await fetch(`${app.url}/api/auth/signup`, { method: 'POST', body: 'x' });
    expect(res.status).toBe(415);
  });
});

describe('POST /api/auth/login, GET /api/auth/me, POST /api/auth/logout', () => {
  it('login 200 + cookie; me 200; logout 204 clears the cookie and invalidates it server-side', async () => {
    const app = await boot();
    const { user } = await signup(app.url, 'Ana', 'ana@example.com');
    const login = await post(`${app.url}/api/auth/login`, { email: 'Ana@Example.com', password: 'password-123' });
    expect(login.status).toBe(200);
    expect(await login.json()).toEqual({ user });
    const cookie = cookieOf(login);

    const me = await fetch(`${app.url}/api/auth/me`, { headers: { cookie } });
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({ user });

    const out = await fetch(`${app.url}/api/auth/logout`, { method: 'POST', headers: { cookie } });
    expect(out.status).toBe(204);
    expect(out.headers.get('set-cookie')).toMatch(/^minuvo_session=; HttpOnly; SameSite=Lax; Path=\/; Max-Age=0$/);

    const after = await fetch(`${app.url}/api/auth/me`, { headers: { cookie } });
    expect(after.status).toBe(401);
    expect(await errorCode(after)).toBe('UNAUTHENTICATED');
  });

  it('401 INVALID_CREDENTIALS, identical for an unknown email and a wrong password', async () => {
    const app = await boot();
    await signup(app.url, 'Ana', 'ana@example.com');
    const unknown = await post(`${app.url}/api/auth/login`, { email: 'nobody@example.com', password: 'password-123' });
    const wrong = await post(`${app.url}/api/auth/login`, { email: 'ana@example.com', password: 'password-999' });
    expect(unknown.status).toBe(401);
    expect(wrong.status).toBe(401);
    expect(await unknown.json()).toEqual(await wrong.json());
  });

  it('400 for a malformed login body', async () => {
    const app = await boot();
    const res = await post(`${app.url}/api/auth/login`, { email: 1 });
    expect(res.status).toBe(400);
    expect(await errorCode(res)).toBe('INVALID_MESSAGE');
  });

  it('429 RATE_LIMITED with Retry-After over the per-email limit', async () => {
    const app = await boot({ LOGIN_RATE_LIMIT_MAX: '2' });
    await post(`${app.url}/api/auth/login`, { email: 'x@example.com', password: 'password-1' });
    await post(`${app.url}/api/auth/login`, { email: 'x@example.com', password: 'password-1' });
    const res = await post(`${app.url}/api/auth/login`, { email: 'x@example.com', password: 'password-1' });
    expect(res.status).toBe(429);
    expect(await errorCode(res)).toBe('RATE_LIMITED');
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
  });

  describe('per-IP login limit behind a trusted proxy (§21.4)', () => {
    const attempt = (url: string, n: number, xff: string) =>
      post(`${url}/api/auth/login`, { email: `u${n}@example.com`, password: 'password-1' }, { 'X-Forwarded-For': xff });

    it('keys the limit by the forwarded IP when the peer is trusted', async () => {
      const app = await boot({ TRUST_PROXY: 'loopback', LOGIN_RATE_LIMIT_IP_MAX: '2' });
      expect((await attempt(app.url, 1, '203.0.113.1')).status).toBe(401);
      expect((await attempt(app.url, 2, '203.0.113.1')).status).toBe(401);
      expect((await attempt(app.url, 3, '203.0.113.1')).status).toBe(429);
      expect((await attempt(app.url, 4, '203.0.113.2')).status).toBe(401);
    });

    it('a spoofed left-most entry does not dodge the limit', async () => {
      const app = await boot({ TRUST_PROXY: 'loopback', LOGIN_RATE_LIMIT_IP_MAX: '2' });
      await attempt(app.url, 1, '9.9.9.1, 203.0.113.1');
      await attempt(app.url, 2, '9.9.9.2, 203.0.113.1');
      expect((await attempt(app.url, 3, '9.9.9.3, 203.0.113.1')).status).toBe(429);
    });

    it('addresses in one IPv6 /64 share the limit', async () => {
      const app = await boot({ TRUST_PROXY: 'loopback', LOGIN_RATE_LIMIT_IP_MAX: '2' });
      expect((await attempt(app.url, 1, '2001:db8:1:2::1')).status).toBe(401);
      expect((await attempt(app.url, 2, '2001:db8:1:2:aaaa::2')).status).toBe(401);
      expect((await attempt(app.url, 3, '2001:db8:1:2:bbbb::3')).status).toBe(429);
      expect((await attempt(app.url, 4, '2001:db8:1:9::1')).status).toBe(401);
    });

    it('ignores X-Forwarded-For when no proxy is trusted', async () => {
      const app = await boot({ LOGIN_RATE_LIMIT_IP_MAX: '2' });
      await attempt(app.url, 1, '203.0.113.1');
      await attempt(app.url, 2, '203.0.113.2');
      expect((await attempt(app.url, 3, '203.0.113.3')).status).toBe(429);
    });
  });

  it('me without a cookie is 401 UNAUTHENTICATED; logout without one is still 204', async () => {
    const app = await boot();
    const me = await fetch(`${app.url}/api/auth/me`);
    expect(me.status).toBe(401);
    expect(await errorCode(me)).toBe('UNAUTHENTICATED');
    expect((await fetch(`${app.url}/api/auth/logout`, { method: 'POST' })).status).toBe(204);
  });
});

describe('extension credentials over REST', () => {
  it('cookie → token; DELETE revokes it; logout revokes all', async () => {
    const app = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    expect((await fetch(`${app.url}/api/extension/token`, { method: 'POST' })).status).toBe(401);
    const issue = await fetch(`${app.url}/api/extension/token`, { method: 'POST', headers: { cookie: ana.cookie } });
    expect(issue.status).toBe(201);
    const a = (await issue.json()) as ExtensionTokenResponse;
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Number.isNaN(Date.parse(a.expiresAt))).toBe(false);

    const del = await fetch(`${app.url}/api/extension/token`, { method: 'DELETE', headers: { authorization: `Bearer ${a.token}` } });
    expect(del.status).toBe(204);
    expect(() => app.context.auth.verifyExtensionToken(a.token)).toThrow();
    expect((await fetch(`${app.url}/api/extension/token`, { method: 'DELETE' })).status).toBe(401);

    const b = (await (await fetch(`${app.url}/api/extension/token`, { method: 'POST', headers: { cookie: ana.cookie } })).json()) as ExtensionTokenResponse;
    await fetch(`${app.url}/api/auth/logout`, { method: 'POST', headers: { cookie: ana.cookie } });
    expect(() => app.context.auth.verifyExtensionToken(b.token)).toThrow();
  });

  it('pairing: start → claim (cookie) → poll (bearer) delivers a token once', async () => {
    const app = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const start = await post(`${app.url}/api/extension/pair`, {});
    expect(start.status).toBe(201);
    const p = (await start.json()) as ExtensionPairStartResponse;
    const poll = () => fetch(`${app.url}/api/extension/pair/${p.pairingId}`, { headers: { authorization: `Bearer ${p.pollToken}` } });

    expect(((await (await poll()).json()) as ExtensionPairPollResponse).status).toBe('pending');
    expect((await fetch(`${app.url}/api/extension/pair/${p.pairingId}`)).status).toBe(404);

    expect((await post(`${app.url}/api/extension/pair/claim`, { pairingId: p.pairingId, code: p.code })).status).toBe(401);
    const wrong = await post(`${app.url}/api/extension/pair/claim`, { pairingId: p.pairingId, code: '------' }, { cookie: ana.cookie });
    expect(wrong.status).toBe(400);
    expect(await errorCode(wrong)).toBe('INVALID_CREDENTIALS');
    const ok = await post(`${app.url}/api/extension/pair/claim`, { pairingId: p.pairingId, code: p.code }, { cookie: ana.cookie });
    expect(ok.status).toBe(204);
    const reused = await post(`${app.url}/api/extension/pair/claim`, { pairingId: p.pairingId, code: p.code }, { cookie: ana.cookie });
    expect(reused.status).toBe(409);

    const approved = (await (await poll()).json()) as ExtensionPairPollResponse;
    expect(approved.status).toBe('approved');
    if (approved.status === 'approved') expect(app.context.auth.verifyExtensionToken(approved.token).id).toBe(ana.user.id);
    expect((await poll()).status).toBe(404);
  });
});

describe('secrets never reach the logs', () => {
  it('passwords, hashes, cookies, tokens and pairing codes stay out of every log line', async () => {
    const lines: string[] = [];
    const app = await boot({}, lines);
    const password = 'Very-Secret-Pa55word';
    const ana = await signup(app.url, 'Ana', 'ana@example.com', password);
    await post(`${app.url}/api/auth/login`, { email: 'ana@example.com', password: 'Wrong-Secret-Pa55' });
    const login = await post(`${app.url}/api/auth/login`, { email: 'ana@example.com', password });
    const token = ((await (await fetch(`${app.url}/api/extension/token`, { method: 'POST', headers: { cookie: ana.cookie } })).json()) as ExtensionTokenResponse).token;
    const p = (await (await post(`${app.url}/api/extension/pair`, {})).json()) as ExtensionPairStartResponse;
    await post(`${app.url}/api/extension/pair/claim`, { pairingId: p.pairingId, code: 'ZZZZZZ' }, { cookie: ana.cookie });
    await post(`${app.url}/api/extension/pair/claim`, { pairingId: p.pairingId, code: p.code }, { cookie: ana.cookie });
    await fetch(`${app.url}/api/auth/logout`, { method: 'POST', headers: { cookie: cookieOf(login) } });

    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(app.config.databasePath);
    const hash = String(db.prepare('SELECT password_hash FROM users').get()!.password_hash);
    db.close();

    const all = lines.join('\n');
    expect(lines.length).toBeGreaterThan(0);
    for (const secret of [password, 'Wrong-Secret-Pa55', hash, hash.split('$')[5]!, ana.cookie.split('=')[1]!, cookieOf(login).split('=')[1]!, token, p.code, p.pollToken]) {
      expect(all).not.toContain(secret);
    }
  });

  it('redacts secret-looking fields by name', async () => {
    const lines: string[] = [];
    const log = createLogger({ sink: (l) => lines.push(l) });
    log.info('x', { password: 'p', passwordHash: 'h', sessionToken: 't', pairingCode: 'c', cookie: 'k', salt: 's' });
    const entry = JSON.parse(lines[0]!) as Record<string, unknown>;
    for (const k of ['password', 'passwordHash', 'sessionToken', 'pairingCode', 'cookie', 'salt']) expect(entry[k]).toBe('[REDACTED]');
  });
});

describe('oversized bodies close the connection (auth and extension routes)', () => {
  /** Raw-socket POST that never finishes its body; resolves with the response head and whether the server closed the socket. */
  async function oversized(url: string, path: string, mode: 'declared' | 'chunked', extraHeaders = ''): Promise<{ head: string; closed: boolean }> {
    const { connect } = await import('node:net');
    const u = new URL(url);
    return new Promise((resolve, reject) => {
      const socket = connect(Number(u.port), u.hostname);
      let received = '';
      let sawHead = false;
      const timer = setTimeout(() => reject(new Error('timed out waiting for the server to close the connection')), 15_000);
      const done = (): void => {
        clearTimeout(timer);
        resolve({ head: received, closed: true });
      };
      socket.on('data', (d) => {
        received += d.toString('latin1');
        sawHead = true;
      });
      socket.on('close', () => (sawHead ? done() : reject(new Error('closed without a response'))));
      socket.on('error', () => undefined); // a reset after the 413 is the intended behaviour
      const base = `POST ${path} HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/json\r\n${extraHeaders}`;
      if (mode === 'declared') {
        socket.write(`${base}Content-Length: 10000000\r\n\r\n{"x":"`);
      } else {
        const chunk = 'a'.repeat(8192);
        socket.write(`${base}Transfer-Encoding: chunked\r\n\r\n`);
        for (let i = 0; i < 4; i++) socket.write(`${chunk.length.toString(16)}\r\n${chunk}\r\n`);
        // the body is never terminated: only a server-side close ends this socket
      }
    });
  }

  /**
   * Raw-socket chunked POST that keeps sending after the 413 arrived, as a slow client would. Resolves with the head
   * and the time from the 413 to the server's close; rejects when the server keeps the socket open (reads the body).
   */
  async function oversizedStreaming(url: string, path: string): Promise<{ head: string; closeAfterHeadMs: number; sentAfterHead: number }> {
    const { connect } = await import('node:net');
    const u = new URL(url);
    return new Promise((resolve, reject) => {
      // half-open: the server's FIN does not end our side, so only the server's destroy closes this socket
      const socket = connect({ port: Number(u.port), host: u.hostname, allowHalfOpen: true });
      const chunk = 'a'.repeat(8192);
      const frame = `${chunk.length.toString(16)}\r\n${chunk}\r\n`;
      let received = '';
      let headAt: number | null = null;
      let sentAfterHead = 0;
      const pump = setInterval(() => {
        if (socket.destroyed || !socket.writable) return;
        socket.write(frame);
        if (headAt !== null) sentAfterHead += frame.length;
      }, 2);
      const timer = setTimeout(() => {
        clearInterval(pump);
        socket.destroy();
        reject(new Error('the server kept the socket open while the client kept sending'));
      }, 10_000);
      socket.on('data', (d) => {
        received += d.toString('latin1');
        if (headAt === null) {
          headAt = Date.now();
          // at least one more chunk right after the 413, the interval keeps sending until the server closes
          if (socket.writable) {
            socket.write(frame);
            sentAfterHead += frame.length;
          }
        }
      });
      socket.on('close', () => {
        clearInterval(pump);
        clearTimeout(timer);
        if (headAt === null) reject(new Error('closed without a response'));
        else resolve({ head: received, closeAfterHeadMs: Date.now() - headAt, sentAfterHead });
      });
      socket.on('error', () => undefined); // a reset while still sending is expected
      socket.write(`POST ${path} HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`);
    });
  }

  it('a client that keeps sending after the 413 still gets the 413, and the server closes the socket after its short linger', async () => {
    const app = await boot();
    const { head, closeAfterHeadMs, sentAfterHead } = await oversizedStreaming(app.url, '/api/auth/login');
    expect(head).toMatch(/^HTTP\/1\.1 413 /);
    expect(head.toLowerCase()).toContain('connection: close');
    expect(head).toContain('INVALID_MESSAGE');
    expect(sentAfterHead).toBeGreaterThan(0); // the client really was still sending
    // The linger really happened (the destroySoon hook is in place on every OS) and is bounded.
    expect(closeAfterHeadMs).toBeGreaterThanOrEqual(BODY_ERROR_LINGER_MS * 0.5);
    expect(closeAfterHeadMs).toBeLessThan(BODY_ERROR_LINGER_MS + 2000); // the body is not read to its end
  });

  /**
   * Raw socket: an oversized chunked body to /api/auth/login, then, as soon as the 413 arrived (inside the linger),
   * `0\r\n\r\n` and `second` on the same socket. Resolves with everything the server sent.
   */
  async function pipelineBehindOversized(url: string, second: (host: string) => string): Promise<string> {
    const { connect } = await import('node:net');
    const u = new URL(url);
    return new Promise<string>((resolve, reject) => {
      // not half-open: the socket ends with the server's FIN; the second request was written before that
      const socket = connect(Number(u.port), u.hostname);
      let received = '';
      let sawHead = false;
      const timer = setTimeout(() => {
        socket.destroy();
        reject(new Error('the server kept the socket open'));
      }, 10_000);
      socket.on('data', (d) => {
        received += d.toString('latin1');
        if (sawHead) return;
        sawHead = true;
        socket.write(`0\r\n\r\n${second(u.host)}`);
      });
      socket.on('close', () => {
        clearTimeout(timer);
        if (!sawHead) reject(new Error('closed without a response'));
        else resolve(received);
      });
      socket.on('error', () => undefined);
      const chunk = 'a'.repeat(8192);
      socket.write(`POST /api/auth/login HTTP/1.1\r\nHost: ${u.host}\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\n\r\n`);
      for (let i = 0; i < 3; i++) socket.write(`${chunk.length.toString(16)}\r\n${chunk}\r\n`); // 24 KB > 16 KB
    });
  }

  const logged = (lines: string[], msg: string): Array<Record<string, unknown>> =>
    lines.map((l) => JSON.parse(l) as Record<string, unknown>).filter((e) => e.msg === msg);

  /** The drop line is logged once the server has read the pipelined request; wait for it instead of sleeping. */
  const waitForDrop = async (lines: string[]): Promise<void> => {
    await expect.poll(() => logged(lines, 'request after 413 dropped').length, { timeout: 3000, interval: 20 }).toBeGreaterThan(0);
    await new Promise((resolve) => setTimeout(resolve, 100)); // a handler that did run would have logged by now
  };

  it('a request pipelined behind an oversized body during the linger is never processed', async () => {
    const lines: string[] = [];
    const app = await boot({}, lines);
    await signup(app.url, 'Ana', 'ana@example.com', 'password-123');
    const { DatabaseSync } = await import('node:sqlite');
    const sessionCount = (): number => {
      const db = new DatabaseSync(app.config.databasePath);
      try {
        return Number(db.prepare('SELECT COUNT(*) AS n FROM auth_sessions').get()!.n);
      } finally {
        db.close();
      }
    };
    const sessionsBefore = sessionCount();
    const valid = JSON.stringify({ email: 'ana@example.com', password: 'password-123' });
    const received = await pipelineBehindOversized(
      app.url,
      (host) => `POST /api/auth/login HTTP/1.1\r\nHost: ${host}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(valid)}\r\n\r\n${valid}`,
    );

    expect(received).toMatch(/^HTTP\/1\.1 413 /);
    expect(received.match(/HTTP\/1\.1 \d{3} /g)).toHaveLength(1); // exactly one response on the socket
    expect(received.toLowerCase()).not.toContain('set-cookie');
    await waitForDrop(lines);
    // the second request really reached the server and was dropped there, exactly once, without any request detail
    expect(logged(lines, 'request after 413 dropped')).toEqual([expect.objectContaining({ level: 'warn', kind: 'http' })]);
    expect(lines.join('\n')).not.toContain('password-123');
    expect(logged(lines, 'login').length + logged(lines, 'login rejected').length).toBe(0); // handler never reached
    expect(sessionCount()).toBe(sessionsBefore); // and no session was created
  });

  it('a websocket upgrade pipelined behind an oversized body is dropped before origin checks, logs and metrics', async () => {
    const lines: string[] = [];
    const app = await boot({}, lines);
    const rejectedBefore = { ...app.context.metrics.snapshot().ws.rejectedTotal };
    const received = await pipelineBehindOversized(
      app.url,
      (host) =>
        `GET /ws HTTP/1.1\r\nHost: ${host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
        'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\nOrigin: https://evil.example\r\n\r\n',
    );

    expect(received).toMatch(/^HTTP\/1\.1 413 /);
    expect(received.match(/HTTP\/1\.1 \d{3} /g)).toHaveLength(1); // no 403, and above all no 101
    await waitForDrop(lines);
    expect(logged(lines, 'request after 413 dropped')).toEqual([expect.objectContaining({ level: 'warn', kind: 'upgrade' })]);
    expect(logged(lines, 'ws origin rejected')).toHaveLength(0); // dropped before the origin check
    expect(app.context.metrics.snapshot().ws.rejectedTotal).toEqual(rejectedBefore);
    expect(app.gateway.connectionCount).toBe(0);
  });

  it.each(['declared', 'chunked'] as const)('POST /api/auth/login with a %s oversized body answers 413 and closes the socket', async (mode) => {
    const app = await boot();
    const { head, closed } = await oversized(app.url, '/api/auth/login', mode);
    expect(head).toMatch(/^HTTP\/1\.1 413 /);
    expect(head.toLowerCase()).toContain('connection: close');
    expect(head).toContain('INVALID_MESSAGE');
    expect(closed).toBe(true);
  });

  it.each(['declared', 'chunked'] as const)('POST /api/extension/pair/claim with a %s oversized body answers 413 and closes the socket', async (mode) => {
    const app = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const { head, closed } = await oversized(app.url, '/api/extension/pair/claim', mode, `Cookie: ${ana.cookie}\r\n`);
    expect(head).toMatch(/^HTTP\/1\.1 413 /);
    expect(head.toLowerCase()).toContain('connection: close');
    expect(closed).toBe(true);
  });
});
