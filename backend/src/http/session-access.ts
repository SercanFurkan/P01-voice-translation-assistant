import type { SessionView } from '../session/view';
import { isValidSessionId } from '../storage/session-store';
import { assertAuthenticated, assertSessionAccess } from './access';
import { sendApiError } from './respond';
import type { RouteContext } from './router';

/**
 * The session of a `/api/sessions/:id*` route, for a caller allowed to see it (ownership rule, ARCHITECTURE §14.4).
 * Every session route starts with this call (or {@link accessibleSessionId}):
 * - 401 UNAUTHENTICATED for an anonymous caller when AUTH_REQUIRED=true, before the id is even looked at, so
 *   anonymous callers learn nothing about which ids exist;
 * - 404 NOT_FOUND for a malformed id, an unknown id and another user's session alike (same body).
 * The lookup goes to memory first, then disk, so a stored session is checked against the `ownerId` of its
 * session.json. Returns null after answering.
 */
export async function accessibleSession(ctx: RouteContext): Promise<SessionView | null> {
  if (!assertAuthenticated(ctx)) return null;
  const id = ctx.params.id ?? '';
  const view = isValidSessionId(id) ? await ctx.app.sessions.find(id) : null;
  if (!view) {
    sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
    return null;
  }
  return assertSessionAccess(ctx, view) ? view : null;
}

/** {@link accessibleSession} for routes that only need the id (they act through the session manager). */
export async function accessibleSessionId(ctx: RouteContext): Promise<string | null> {
  const view = await accessibleSession(ctx);
  return view ? view.sessionId : null;
}
