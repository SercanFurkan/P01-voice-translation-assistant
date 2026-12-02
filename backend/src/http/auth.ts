import type { IncomingMessage } from 'node:http';
import type { AuthUser } from '@p01/shared';
import { parseCookies } from '../auth/cookies';
import type { AuthService } from '../auth/service';
import { sendApiError } from './respond';
import type { RouteContext } from './router';

/** Name of the login session cookie (ARCHITECTURE §14.2). */
export const SESSION_COOKIE_NAME = 'minuvo_session';

const cache = new WeakMap<IncomingMessage, AuthUser | null>();

export function sessionCookieValue(req: IncomingMessage): string | undefined {
  return parseCookies(req.headers.cookie).get(SESSION_COOKIE_NAME);
}

/** The cookie user of this request (resolved once per request), or null. */
export function userFromRequest(req: IncomingMessage, auth: AuthService): AuthUser | null {
  if (cache.has(req)) return cache.get(req) ?? null;
  const user = auth.userFromSession(sessionCookieValue(req));
  cache.set(req, user);
  return user;
}

export function requestUser(ctx: RouteContext): AuthUser | null {
  return userFromRequest(ctx.req, ctx.app.auth);
}

/** The cookie user, or answers 401 UNAUTHENTICATED and returns null. */
export function requireUser(ctx: RouteContext): AuthUser | null {
  const user = requestUser(ctx);
  if (!user) sendApiError(ctx.res, 401, 'UNAUTHENTICATED', 'Log in to continue.');
  return user;
}

/** `Authorization: Bearer <token>` value, if any. */
export function bearerToken(req: IncomingMessage): string | undefined {
  const h = req.headers.authorization;
  if (typeof h !== 'string') return undefined;
  const m = /^Bearer\s+(\S+)\s*$/i.exec(h);
  return m?.[1];
}

/** Direct peer address. No proxy headers are trusted until hosting is designed (issue #11). */
export function clientIp(req: IncomingMessage): string {
  return req.socket.remoteAddress ?? 'unknown';
}
