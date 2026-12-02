import { LANGUAGE_CODES, type ExportFormat, type ExportInclude, type ExportPreset, type LanguageCode } from '@p01/shared';
import { PdfQueueFullError, PdfTimeoutError, PdfUnavailableError } from '../../export/pdf-renderer';
import { exportFilename } from '../../export/format';
import { selectNotes } from '../../export/notes-md';
import type { ExportRequest } from '../../export/service';
import { isValidSessionId } from '../../storage/session-store';
import { assertSessionAccess } from '../access';
import { sendApiError, sendBuffer } from '../respond';
import type { Router } from '../router';

const FORMATS: readonly ExportFormat[] = ['pdf', 'docx', 'zip'];
const INCLUDES: readonly ExportInclude[] = ['notes', 'transcript'];
const isLanguage = (v: string): v is LanguageCode => (LANGUAGE_CODES as readonly string[]).includes(v);

type Parsed = { format: ExportFormat; lang: LanguageCode | 'all'; include: ExportInclude[] | null; preset: ExportPreset | null };

/** Syntax checks only (ARCHITECTURE §13.1); returns an error message or the parsed params. */
function parseParams(url: URL): Parsed | string {
  const q = url.searchParams;
  const format = q.get('format');
  if (format === null || !(FORMATS as readonly string[]).includes(format)) return 'format must be "pdf", "docx" or "zip".';
  const rawLang = q.get('lang') ?? 'all';
  if (rawLang !== 'all' && !isLanguage(rawLang)) return 'lang must be a language code or "all".';

  let include: ExportInclude[] | null = null;
  const rawInclude = q.get('include');
  if (rawInclude !== null) {
    const items = rawInclude.split(',');
    const valid = items.every((i) => (INCLUDES as readonly string[]).includes(i)) && new Set(items).size === items.length;
    if (!valid) return 'include must be a non-empty comma list of "notes" and "transcript" without duplicates.';
    include = INCLUDES.filter((i) => items.includes(i));
  }

  const rawPreset = q.get('preset');
  if (rawPreset !== null && (rawPreset !== 'notebooklm' || format !== 'zip')) return 'preset must be "notebooklm" and is only valid with format=zip.';
  const preset: ExportPreset | null = format === 'zip' ? 'notebooklm' : null;
  return { format: format as ExportFormat, lang: rawLang as LanguageCode | 'all', include, preset };
}

export function registerExportRoute(router: Router): void {
  router.get('/api/sessions/:id/export', async (ctx) => {
    const parsed = parseParams(ctx.url);
    if (typeof parsed === 'string') {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', parsed);
      return;
    }
    const id = ctx.params.id ?? '';
    const view = isValidSessionId(id) ? await ctx.app.sessions.find(id) : null;
    if (!view) {
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
      return;
    }
    if (!assertSessionAccess(ctx, view)) return;

    const { format, lang, preset } = parsed;
    if (lang !== 'all' && lang !== view.config.sourceLanguage && lang !== view.config.targetLanguage) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'lang must be the source or the target language of the session.');
      return;
    }
    const hasNotes = selectNotes(view, lang) !== null;
    let include = parsed.include;
    if (include === null) include = hasNotes ? ['notes', 'transcript'] : ['transcript'];
    else if (include.includes('notes') && !hasNotes) {
      sendApiError(ctx.res, 409, 'INVALID_STATE', 'The notes are not ready.');
      return;
    }

    const request: ExportRequest = { format, lang, include, preset };
    const started = Date.now();
    try {
      const result = await ctx.app.exports.export(view, request, null);
      ctx.app.log.info('export', {
        sessionId: view.sessionId,
        format,
        lang,
        include: include.join(','),
        bytes: result.body.length,
        durationMs: Date.now() - started,
        cacheHit: result.cacheHit,
      });
      sendBuffer(ctx.res, 200, result.contentType, result.body, {
        'Content-Disposition': `attachment; filename="${exportFilename(view, format, lang)}"`,
      });
    } catch (err) {
      // Never log err.message (it may hold paths or content): only the error name / code.
      const errorName = err instanceof Error ? err.name : 'unknown';
      ctx.app.log.warn('export failed', { sessionId: view.sessionId, format, errorName });
      if (err instanceof PdfUnavailableError) {
        // No Chromium, or one that cannot start: the same public message, not retryable.
        sendApiError(ctx.res, 503, 'INTERNAL_ERROR', err.message, false);
      } else if (err instanceof PdfTimeoutError || err instanceof PdfQueueFullError) {
        sendApiError(ctx.res, 503, 'INTERNAL_ERROR', err.message, true, { 'Retry-After': '5' });
      } else {
        sendApiError(ctx.res, 500, 'INTERNAL_ERROR', 'Internal server error.', false);
      }
    }
  });
}
