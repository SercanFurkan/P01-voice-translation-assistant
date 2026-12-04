import type { AuthUserResponse } from '@p01/shared';
import { clearSessionCookie, serializeSessionCookie } from '../../auth/cookies';
import { AuthError, type LoginResult } from '../../auth/service';
import { parseLogin, parseSignup } from '../../auth/validate';
import { clientIp, requireUser, SESSION_COOKIE_NAME, sessionCookieValue } from '../auth';
import { readJsonBody, sendBodyError } from '../body';
import { sendApiError, sendJson } from '../respond';
import type { RouteContext, Router } from '../router';

/** `Secure` once the site is served over HTTPS (PUBLIC_BASE_URL, issue #11). */
export function cookieSecure(ctx: RouteContext): boolean {
  return ctx.app.config.publicBaseUrl?.startsWith('https://') ?? false;
}

/** Maps AuthError to its status; anything else is rethrown (router answers 500). */
export function sendAuthError(ctx: RouteContext, err: unknown): void {
  if (!(err instanceof AuthError)) throw err;
  const headers: Record<string, string> = {};
  if (err.retryAfterMs !== undefined) headers['Retry-After'] = String(Math.ceil(err.retryAfterMs / 1000));
  sendApiError(ctx.res, err.status, err.code, err.message, err.retryable, headers);
}

function sendLoggedIn(ctx: RouteContext, status: 200 | 201, result: LoginResult): void {
  const cookie = serializeSessionCookie(SESSION_COOKIE_NAME, result.sessionToken, {
    maxAgeSec: (result.expiresAt - Date.now()) / 1000,
    secure: cookieSecure(ctx),
  });
  const body: AuthUserResponse = { user: result.user };
  sendJson(ctx.res, status, body, { 'Set-Cookie': cookie });
}

async function body(ctx: RouteContext): Promise<unknown | undefined> {
  const parsed = await readJsonBody(ctx.req);
  if (parsed.ok) return parsed.value;
  sendBodyError(ctx.req, ctx.res, parsed);
  return undefined;
}

export function registerAuthRoutes(router: Router): void {
  router.post('/api/auth/signup', async (ctx) => {
    const raw = await body(ctx);
    if (raw === undefined) return;
    const input = parseSignup(raw);
    if (!input.ok) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', input.message);
      return;
    }
    try {
      sendLoggedIn(ctx, 201, await ctx.app.auth.signup(input.value, clientIp(ctx.req, ctx.app.config.trustProxy)));
    } catch (err) {
      sendAuthError(ctx, err);
    }
  });

  router.post('/api/auth/login', async (ctx) => {
    const raw = await body(ctx);
    if (raw === undefined) return;
    const input = parseLogin(raw);
    if (!input.ok) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', input.message);
      return;
    }
    try {
      sendLoggedIn(ctx, 200, await ctx.app.auth.login(input.value, clientIp(ctx.req, ctx.app.config.trustProxy)));
    } catch (err) {
      sendAuthError(ctx, err);
    }
  });

  router.post('/api/auth/logout', (ctx) => {
    ctx.app.auth.logout(sessionCookieValue(ctx.req));
    ctx.res.writeHead(204, { 'Set-Cookie': clearSessionCookie(SESSION_COOKIE_NAME, cookieSecure(ctx)), 'Cache-Control': 'no-store' });
    ctx.res.end();
  });

  router.get('/api/auth/me', (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    const res: AuthUserResponse = { user };
    sendJson(ctx.res, 200, res);
  });
}
