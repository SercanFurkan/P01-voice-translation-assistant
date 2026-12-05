import {
  EXPORT_DESTINATIONS,
  LANGUAGE_CODES,
  type ExportDestination,
  type ExportInclude,
  type ExportJob,
  type LanguageCode,
} from '@p01/shared';
import { selectNotes } from '../../export/notes-md';
import { MAX_PENDING_JOBS_PER_USER, toExportJob, type ExportJobParams } from '../../integrations/jobs';
import { normalizePageId } from '../../integrations/notion/client';
import { requireUser } from '../auth';
import { readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError, sendJson } from '../respond';
import type { RouteContext, Router } from '../router';
import { accessibleSession } from '../session-access';
import { answerIfDisabled } from './integrations';
import { isSessionLanguage } from '../../session/notes-languages';

const INCLUDES: readonly ExportInclude[] = ['notes', 'transcript'];
const FOLDER_ID = /^[A-Za-z0-9_-]{1,200}$/;
const isDestination = (v: string): v is ExportDestination => (EXPORT_DESTINATIONS as readonly string[]).includes(v);
const isLanguage = (v: string): v is LanguageCode => (LANGUAGE_CODES as readonly string[]).includes(v);

interface ParsedBody {
  lang: LanguageCode | 'all';
  include: ExportInclude[] | null;
  parentPageId?: string;
  folderId?: string;
}

/** Syntax checks of the POST body (ARCHITECTURE §18.5). Returns an error message or the parsed values. */
function parseBody(raw: unknown, destination: ExportDestination): ParsedBody | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'The body must be a JSON object.';
  const b = raw as Record<string, unknown>;
  let lang: LanguageCode | 'all' = 'all';
  if (b.lang !== undefined) {
    if (typeof b.lang !== 'string' || (b.lang !== 'all' && !isLanguage(b.lang))) return 'lang must be a language code or "all".';
    lang = b.lang as LanguageCode | 'all';
  }
  let include: ExportInclude[] | null = null;
  if (b.include !== undefined) {
    const items = b.include;
    const valid =
      Array.isArray(items) &&
      items.length > 0 &&
      items.every((i) => typeof i === 'string' && (INCLUDES as readonly string[]).includes(i)) &&
      new Set(items).size === items.length;
    if (!valid) return 'include must be a non-empty array of "notes" and "transcript" without duplicates.';
    include = INCLUDES.filter((i) => (items as string[]).includes(i));
  }
  const out: ParsedBody = { lang, include };
  if (destination === 'notion' && b.parentPageId !== undefined) {
    const id = typeof b.parentPageId === 'string' ? normalizePageId(b.parentPageId.trim()) : null;
    if (!id) return 'parentPageId must be a Notion page id (32 hex characters).';
    out.parentPageId = id;
  }
  if (destination === 'google-docs' && b.folderId !== undefined) {
    if (typeof b.folderId !== 'string' || !FOLDER_ID.test(b.folderId)) return 'folderId must match [A-Za-z0-9_-]{1,200}.';
    out.folderId = b.folderId;
  }
  return out;
}

/** Empty body (no Content-Type, nothing sent) counts as `{}`. */
async function readBody(ctx: RouteContext): Promise<unknown | undefined> {
  const { headers } = ctx.req;
  if (headers['content-type'] === undefined && (headers['content-length'] === '0' || headers['content-length'] === undefined) && headers['transfer-encoding'] === undefined) return {};
  const parsed = await readJsonBody(ctx.req);
  if (parsed.ok) return parsed.value;
  sendBodyError(ctx.req, ctx.res, parsed);
  return undefined;
}

export function registerExportJobRoutes(router: Router): void {
  router.post('/api/sessions/:id/export/:destination', async (ctx) => {
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const user = requireUser(ctx);
    if (!user) return;
    const destination = ctx.params.destination ?? '';
    if (!isDestination(destination)) {
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Unknown export destination.');
      return;
    }
    if (answerIfDisabled(ctx)) return;

    const raw = await readBody(ctx);
    if (raw === undefined) return;
    const parsed = parseBody(raw, destination);
    if (typeof parsed === 'string') {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', parsed);
      return;
    }
    const view = await accessibleSession(ctx);
    if (!view) return;

    const { lang } = parsed;
    if (lang !== 'all' && !isSessionLanguage(view.config, lang)) {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'lang must be a language of the session (source, target or extra target).');
      return;
    }
    const hasNotes = selectNotes(view, lang) !== null;
    let include = parsed.include;
    if (include === null) include = hasNotes ? ['notes', 'transcript'] : ['transcript'];
    else if (include.includes('notes') && !hasNotes) {
      sendApiError(ctx.res, 409, 'INVALID_STATE', 'The notes are not ready.');
      return;
    }

    const { integrations } = ctx.app;
    if (!integrations.provider(destination)) {
      sendApiError(ctx.res, 503, 'INTERNAL_ERROR', 'This integration is not configured on this server.', false);
      return;
    }
    const connection = integrations.store.find(user.id, destination);
    if (!connection) {
      sendApiError(ctx.res, 409, 'INTEGRATION_NOT_CONNECTED', 'Connect the integration first.');
      return;
    }
    if (connection.status === 'needs_reauth') {
      sendApiError(ctx.res, 409, 'INTEGRATION_AUTH_FAILED', 'The connection was rejected. Reconnect the integration.');
      return;
    }
    if (integrations.jobStore.countPendingExports(user.id) >= MAX_PENDING_JOBS_PER_USER) {
      sendApiError(ctx.res, 429, 'RATE_LIMITED', 'Too many exports are running. Try again in a moment.', true, { 'Retry-After': '5' });
      return;
    }

    const params: Omit<ExportJobParams, 'jobId'> = {
      userId: user.id,
      sessionId: view.sessionId,
      destination,
      lang,
      include,
      ...(parsed.parentPageId ? { parentPageId: parsed.parentPageId } : {}),
      ...(parsed.folderId ? { folderId: parsed.folderId } : {}),
    };
    const job = integrations.jobs.submit(params);
    sendJson(ctx.res, 202, { jobId: job.jobId });
  });

  router.get('/api/export-jobs/:jobId', (ctx) => {
    const user = requireUser(ctx);
    if (!user) return;
    if (answerIfDisabled(ctx)) return;
    const row = ctx.app.integrations.jobStore.find(ctx.params.jobId ?? '');
    if (!row || row.userId !== user.id) {
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Export job not found.');
      return;
    }
    const job: ExportJob = toExportJob(row);
    sendJson(ctx.res, 200, job);
  });
}
