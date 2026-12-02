import type { SessionView } from '../session/view';
import type { RouteContext } from './router';

/**
 * Single hook for "may this caller read this session?". Returns false after answering the request itself.
 * Currently everyone who knows the (unguessable) session id is allowed.
 */
export function assertSessionAccess(_ctx: RouteContext, _view: SessionView): boolean {
  // TODO(#5): owner check
  return true;
}
