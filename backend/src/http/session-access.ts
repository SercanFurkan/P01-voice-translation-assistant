import { isValidSessionId } from '../storage/session-store';
import { canAccessSession } from './access';
import { sendApiError } from './respond';
import type { RouteContext } from './router';

/**
 * The session id of a `/api/sessions/:id*` route if it is well-formed and the owner hook lets the caller reach it.
 * Otherwise it answers 404 NOT_FOUND (the same body as an unknown session) and returns null. Every session route
 * starts with this call (ARCHITECTURE section 15.5).
 */
export async function accessibleSessionId(ctx: RouteContext): Promise<string | null> {
  const id = ctx.params.id ?? '';
  if (!isValidSessionId(id) || !(await canAccessSession(ctx, id))) {
    sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
    return null;
  }
  return id;
}
