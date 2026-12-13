import type { SegmentsResponse, SessionInfoResponse, TranscriptFormat } from '@p01/shared';
import { renderTranscriptMarkdown } from '../../export/transcript-md';
import { renderTranscriptText } from '../../export/transcript-txt';
import { transcriptFilename } from '../../export/format';
import { downloadsFor } from '../../session/session';
import type { SessionView } from '../../session/view';
import { sendApiError, sendJson, sendText } from '../respond';
import type { Router, RouteContext } from '../router';
import { accessibleSession } from '../session-access';
import { guardRepository } from './meetings';

export function sessionInfo(view: SessionView, title?: string | null): SessionInfoResponse {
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
    consent: view.consent ?? null,
    ...(title !== undefined ? { title } : {}),
  };
}

export function registerSessionRoutes(router: Router): void {
  router.get('/api/sessions/:id', async (ctx) => {
    const view = await accessibleSession(ctx);
    if (!view) return;
    // The display title exists only with STORAGE_BACKEND=db (§20.8).
    const repository = ctx.app.meetings;
    const meta = repository ? guardRepository(ctx, 'meta', () => repository.getMeta(view.sessionId)) : null;
    if (meta && !meta.ok) return;
    const title = meta?.ok ? meta.value : null;
    sendJson(ctx.res, 200, sessionInfo(view, title ? title.title : repository ? null : undefined));
  });

  router.get('/api/sessions/:id/transcript', async (ctx) => {
    const raw = ctx.url.searchParams.get('format') ?? 'md';
    if (raw !== 'md' && raw !== 'txt') {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'format must be "md" or "txt".');
      return;
    }
    const format: TranscriptFormat = raw;
    const view = await accessibleSession(ctx);
    if (!view) return;
    const body = format === 'md' ? renderTranscriptMarkdown(view) : renderTranscriptText(view);
    const type = format === 'md' ? 'text/markdown; charset=utf-8' : 'text/plain; charset=utf-8';
    sendText(ctx.res, 200, type, body, {
      'Content-Disposition': `attachment; filename="${transcriptFilename(view, format)}"`,
    });
  });

  // `/api/sessions/search` is registered earlier (routes/index.ts, before the session routes); `:id/segments` has an extra path segment, so it never matches `/api/sessions/:id` or `/search`.
  router.get('/api/sessions/:id/segments', async (ctx) => {
    const view = await accessibleSession(ctx);
    if (!view) return;
    const body: SegmentsResponse = { segments: [...view.segments].sort((a, b) => a.index - b.index) };
    sendJson(ctx.res, 200, body);
  });
}
