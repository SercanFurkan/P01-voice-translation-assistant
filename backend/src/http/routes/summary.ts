import type { SummaryRequestAccepted, SummaryResponse } from '@p01/shared';
import { summaryFilename } from '../../export/format';
import { renderSummaryDocument } from '../../export/summary-md';
import { isValidSessionId } from '../../storage/session-store';
import { sendApiError, sendJson, sendText } from '../respond';
import type { Router } from '../router';
import { findSessionOr404 } from './sessions';

export function registerSummaryRoutes(router: Router): void {
  router.get('/api/sessions/:id/summary', async (ctx) => {
    const format = ctx.url.searchParams.get('format');
    if (format !== null && format !== 'json' && format !== 'md') {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'format must be "json" or "md".');
      return;
    }
    const view = await findSessionOr404(ctx);
    if (!view) return;

    if (format === 'md') {
      if (view.summaryStatus !== 'ready' || !view.summary) {
        sendApiError(ctx.res, 404, 'NOT_FOUND', 'The summary is not ready.');
        return;
      }
      sendText(ctx.res, 200, 'text/markdown; charset=utf-8', renderSummaryDocument(view.summary), {
        'Content-Disposition': `attachment; filename="${summaryFilename(view)}"`,
      });
      return;
    }

    switch (view.summaryStatus) {
      case 'ready': {
        const body: SummaryResponse = { status: 'ready', summary: view.summary! };
        sendJson(ctx.res, 200, body);
        return;
      }
      case 'failed': {
        const body: SummaryResponse = {
          status: 'failed',
          error: view.summaryError ?? { code: 'SUMMARY_FAILED', message: 'Summary generation failed.', retryable: true },
        };
        sendJson(ctx.res, 200, body);
        return;
      }
      default: {
        const body: SummaryResponse = { status: view.summaryStatus };
        sendJson(ctx.res, 202, body);
      }
    }
  });

  router.post('/api/sessions/:id/summary', async (ctx) => {
    const id = ctx.params.id ?? '';
    const result = isValidSessionId(id) ? await ctx.app.sessions.requestSummary(id) : 'not_found';
    if (result === 'not_found') {
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
      return;
    }
    if (result === 'shutting_down') {
      sendApiError(ctx.res, 409, 'INVALID_STATE', 'The server is shutting down.', true);
      return;
    }
    if (result === 'invalid_state') {
      sendApiError(ctx.res, 409, 'INVALID_STATE', 'The session has not ended yet.');
      return;
    }
    const body: SummaryRequestAccepted = { status: 'pending' };
    sendJson(ctx.res, 202, body);
  });
}
