import type { AuthUser } from '@p01/shared';
import type { SessionView } from '../session/view';
import { requestUser } from './auth';
import { sendApiError } from './respond';
import type { RouteContext } from './router';

/**
 * Ownership rule (ARCHITECTURE §14.4), shared by REST and /ws:
 * - a session with an owner is visible only to that user;
 * - a session without an owner (anonymous local mode, or created before accounts) is visible only while
 *   AUTH_REQUIRED=false.
 */
export function canAccessSession(ownerId: string | null | undefined, user: AuthUser | null, authRequired: boolean): boolean {
  if (ownerId) return user?.id === ownerId;
  return !authRequired;
}

/**
 * Answers 401 when AUTH_REQUIRED=true and there is no user. Call before looking the session up, so anonymous
 * callers learn nothing about which ids exist. Returns false after answering.
 */
export function assertAuthenticated(ctx: RouteContext): boolean {
  if (!ctx.app.config.authRequired || requestUser(ctx)) return true;
  sendApiError(ctx.res, 401, 'UNAUTHENTICATED', 'Log in to continue.');
  return false;
}

/** "May this caller read this session?" Other users' sessions answer 404, so their ids are not revealed. */
export function assertSessionAccess(ctx: RouteContext, view: SessionView): boolean {
  if (canAccessSession(view.ownerId, requestUser(ctx), ctx.app.config.authRequired)) return true;
  sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
  return false;
}
