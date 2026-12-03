import type { ApiErrorResponse } from '@p01/shared';
import { requireUser } from '../auth';
import { readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError, sendJson } from '../respond';
import type { Router } from '../router';
import { accessibleSession } from '../session-access';
import { answerIfDisabled } from './integrations';

export function registerShareRoutes(router: Router): void {
  /** Manual delivery of the session's notes to a saved destination (§19.5). */
  router.post('/api/sessions/:id/share', async (ctx) => {
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const user = requireUser(ctx);
    if (!user || answerIfDisabled(ctx)) return;
    const parsed = await readJsonBody(ctx.req);
    if (!parsed.ok) {
      sendBodyError(ctx.req, ctx.res, parsed);
      return;
    }
    const raw = parsed.value as { destinationId?: unknown } | null;
    if (typeof raw !== 'object' || raw === null || typeof raw.destinationId !== 'string' || raw.destinationId.length === 0 || raw.destinationId.length > 100) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'destinationId must be a string.');
      return;
    }
    const view = await accessibleSession(ctx);
    if (!view) return;
    const share = ctx.app.share;
    const destination = share.destinations!.find(user.id, raw.destinationId);
    if (!destination) {
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Destination not found.');
      return;
    }
    // The destination's language, else the primary notes language (first variant).
    const language = destination.lang ?? view.notes.variants[0]?.language;
    const notes = view.finalNotes.find((n) => n.language === language);
    if (!notes) {
      sendApiError(ctx.res, 409, 'INVALID_STATE', 'The notes are not ready.');
      return;
    }
    if (share.deliveriesFull(user.id)) {
      const error: ApiErrorResponse = { error: { code: 'RATE_LIMITED', message: 'Too many deliveries are waiting; try again later.', retryable: true, retryAfterMs: 60_000 } };
      sendJson(ctx.res, 429, error, { 'Retry-After': '60' });
      return;
    }
    const job = share.deliver({ userId: user.id, sessionId: view.sessionId, destination, language: notes.language, generatedAt: notes.generatedAt, trigger: 'manual' });
    sendJson(ctx.res, 202, { jobId: job!.jobId });
  });
}
