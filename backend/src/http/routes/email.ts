import type { ApiErrorResponse } from '@p01/shared';
import { selectNotes } from '../../export/notes-md';
import { MAX_PENDING_JOBS_PER_USER } from '../../integrations/jobs';
import { parseEmailRequest } from '../../share/email/validate';
import { requireUser } from '../auth';
import { readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError, sendJson } from '../respond';
import type { Router } from '../router';
import { accessibleSession } from '../session-access';
import { answerIfDisabled } from './integrations';
import { isSessionLanguage } from '../../session/notes-languages';

export function registerEmailRoutes(router: Router): void {
  router.post('/api/sessions/:id/email', async (ctx) => {
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const user = requireUser(ctx);
    if (!user || answerIfDisabled(ctx)) return;
    if (!ctx.app.share.emailEnabled) {
      sendApiError(ctx.res, 503, 'INTERNAL_ERROR', 'Email is not configured on this server.', false);
      return;
    }
    const body = await readJsonBody(ctx.req);
    if (!body.ok) {
      sendBodyError(ctx.req, ctx.res, body);
      return;
    }
    const parsed = parseEmailRequest(body.value);
    if (!parsed.ok) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', parsed.message);
      return;
    }
    const view = await accessibleSession(ctx);
    if (!view) return;
    const request = parsed.value;
    if (!isSessionLanguage(view.config, request.lang)) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'lang must be a language of the session (source, target or extra target).');
      return;
    }
    if (request.include.includes('notes') && selectNotes(view, request.lang) === null) {
      sendApiError(ctx.res, 409, 'INVALID_STATE', 'The notes are not ready.');
      return;
    }

    const limit = ctx.app.share.checkEmailLimits(user.id, view.sessionId);
    if (!limit.ok) {
      const message =
        limit.scope === 'session' ? 'This meeting was already emailed 3 times.' : `Email limit reached (${limit.scope === 'hour' ? 'per hour' : 'per day'}). Try again later.`;
      const retryable = limit.retryAfterMs !== undefined;
      const error: ApiErrorResponse = { error: { code: 'RATE_LIMITED', message, retryable, ...(retryable ? { retryAfterMs: limit.retryAfterMs } : {}) } };
      sendJson(ctx.res, 429, error, retryable ? { 'Retry-After': String(Math.ceil(limit.retryAfterMs! / 1000)) } : {});
      return;
    }
    if (ctx.app.integrations.jobStore.countPendingExports(user.id) >= MAX_PENDING_JOBS_PER_USER) {
      sendApiError(ctx.res, 429, 'RATE_LIMITED', 'Too many exports are running. Try again in a moment.', true, { 'Retry-After': '5' });
      return;
    }
    const job = ctx.app.share.queueEmail({ userId: user.id, view, request });
    sendJson(ctx.res, 202, { jobId: job.jobId });
  });
}
