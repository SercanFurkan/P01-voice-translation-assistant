import type { SessionInfoResponse, TranscriptFormat } from '@p01/shared';
import { renderTranscriptMarkdown } from '../../export/transcript-md';
import { renderTranscriptText } from '../../export/transcript-txt';
import { transcriptFilename } from '../../export/format';
import { downloadsFor } from '../../session/session';
import type { SessionView } from '../../session/view';
import { sendApiError, sendJson, sendText } from '../respond';
import type { Router, RouteContext } from '../router';
import { accessibleSessionId } from '../session-access';

/** Owner hook, then the session lookup (memory, then disk), or answers 404. */
export async function findSessionOr404(ctx: RouteContext): Promise<SessionView | null> {
  const id = await accessibleSessionId(ctx);
  if (id === null) return null;
  const view = await ctx.app.sessions.find(id);
  if (!view) sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
  return view;
}

export function sessionInfo(view: SessionView): SessionInfoResponse {
  return {
    sessionId: view.sessionId,
    state: view.state,
    config: view.config,
    startedAt: view.startedAt,
    endedAt: view.endedAt,
    durationMs: view.durationMs,
    segmentCount: view.segments.length,
    notes: view.notes,
    downloads: downloadsFor(view.sessionId),
  };
}

export function registerSessionRoutes(router: Router): void {
  router.get('/api/sessions/:id', async (ctx) => {
    const view = await findSessionOr404(ctx);
    if (view) sendJson(ctx.res, 200, sessionInfo(view));
  });

  router.get('/api/sessions/:id/transcript', async (ctx) => {
    const raw = ctx.url.searchParams.get('format') ?? 'md';
    if (raw !== 'md' && raw !== 'txt') {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'format must be "md" or "txt".');
      return;
    }
    const format: TranscriptFormat = raw;
    const view = await findSessionOr404(ctx);
    if (!view) return;
    const body = format === 'md' ? renderTranscriptMarkdown(view) : renderTranscriptText(view);
    const type = format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8';
    sendText(ctx.res, 200, type, body, {
      'Content-Disposition': `attachment; filename="${transcriptFilename(view, format)}"`,
    });
  });
}
