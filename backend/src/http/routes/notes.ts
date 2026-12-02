import { LANGUAGE_CODES, type LanguageCode, type NotesDownloadLanguage, type NotesRequestAccepted, type NotesResponse } from '@p01/shared';
import { notesFilename } from '../../export/format';
import { renderNotesDocument, selectNotes } from '../../export/notes-md';
import { sendApiError, sendJson, sendText } from '../respond';
import type { RouteContext, Router } from '../router';
import { accessibleSessionId } from '../session-access';

const isLanguage = (v: string): v is LanguageCode => (LANGUAGE_CODES as readonly string[]).includes(v);

/** 202/200 body: the notes state after the action. */
async function sendAccepted(ctx: RouteContext, id: string, status: 200 | 202): Promise<void> {
  const view = await ctx.app.sessions.find(id);
  if (!view) {
    sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
    return;
  }
  const body: NotesRequestAccepted = { notes: view.notes };
  sendJson(ctx.res, status, body);
}

/** Maps the manager's non-success results to the §12.6 status codes. Returns true if it answered. */
function answerFailure(ctx: RouteContext, result: string): boolean {
  switch (result) {
    case 'not_found':
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
      return true;
    case 'shutting_down':
      sendApiError(ctx.res, 409, 'INVALID_STATE', 'The server is shutting down.', true);
      return true;
    case 'unsupported':
      sendApiError(ctx.res, 400, 'UNSUPPORTED_LANGUAGE', 'Notes can only be requested in the source or the target language.');
      return true;
    case 'invalid_state':
      sendApiError(ctx.res, 409, 'INVALID_STATE', 'The meeting has not ended, or the primary notes are not available.');
      return true;
    default:
      return false;
  }
}

export function registerNotesRoutes(router: Router): void {
  router.get('/api/sessions/:id/notes', async (ctx) => {
    const format = ctx.url.searchParams.get('format') ?? 'json';
    if (format !== 'json' && format !== 'md') {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'format must be "json" or "md".');
      return;
    }
    const rawLang = ctx.url.searchParams.get('lang') ?? 'all';
    if (format === 'md' && rawLang !== 'all' && !isLanguage(rawLang)) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'lang must be a language code or "all".');
      return;
    }
    const id = await accessibleSessionId(ctx);
    if (id === null) return;
    const view = await ctx.app.sessions.find(id);
    if (!view) {
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
      return;
    }

    if (format === 'md') {
      const lang = rawLang as NotesDownloadLanguage;
      const selection = selectNotes(view, lang);
      if (!selection) {
        sendApiError(ctx.res, 404, 'NOT_FOUND', 'The notes are not ready.');
        return;
      }
      sendText(ctx.res, 200, 'text/markdown; charset=utf-8', renderNotesDocument(view, selection), {
        'Content-Disposition': `attachment; filename="${notesFilename(view, lang)}"`,
      });
      return;
    }

    const body: NotesResponse = { notes: view.notes, finalNotes: view.finalNotes, liveNotes: view.liveNotes };
    sendJson(ctx.res, 200, body);
  });

  router.post('/api/sessions/:id/notes', async (ctx) => {
    const id = await accessibleSessionId(ctx);
    if (id === null) return;
    const result = await ctx.app.sessions.regenerateNotes(id);
    if (answerFailure(ctx, result)) return;
    await sendAccepted(ctx, id, 202);
  });

  router.post('/api/sessions/:id/notes/:lang', async (ctx) => {
    const id = await accessibleSessionId(ctx);
    if (id === null) return;
    const lang = ctx.params.lang ?? '';
    const result = await ctx.app.sessions.requestNotesLanguage(id, lang);
    if (answerFailure(ctx, result)) return;
    await sendAccepted(ctx, id, result === 'ready' ? 200 : 202);
  });
}
