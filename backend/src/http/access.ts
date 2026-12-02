import type { SessionId } from '@p01/shared';
import type { RouteContext } from './router';

/**
 * Owner hook of the session routes (ARCHITECTURE §15.5). Today every caller may reach every session, because
 * session ids are unguessable and there are no accounts. Issue #5 implements it by comparing the signed-in user
 * (cookie) with the session owner. A route answers `false` exactly like an unknown session: 404 NOT_FOUND with the
 * same body, so a foreign session id cannot be probed.
 */
export function canAccessSession(_ctx: RouteContext, _sessionId: SessionId): boolean | Promise<boolean> {
  return true;
}
