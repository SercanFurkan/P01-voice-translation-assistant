import type { SearchHit, SearchResponse, SessionListResponse, SessionTitleResponse } from '@p01/shared';
import { encodeListCursor, encodeSearchCursor, ParamError, parseListParams, parseSearchParams } from '../../meetings/params';
import type { MeetingRepository, OwnerScope } from '../../meetings/repository';
import { buildSnippet } from '../../meetings/snippet';
import { normalizeTitle } from '../../meetings/title';
import { assertAuthenticated } from '../access';
import { requestUser } from '../auth';
import { MAX_SPEAKER_BODY_BYTES, readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError, sendJson } from '../respond';
import type { RouteContext, Router } from '../router';
import { accessibleSession } from '../session-access';

/*
 * Past meetings: list, search, rename and delete (ARCHITECTURE §20.10, §20.11). This file is registered before the
 * session routes so that `/api/sessions/search` is not taken for `/api/sessions/:id`.
 */

/** 503 for the features that need the database. Returns the repository, or null after answering. */
export function requireRepository(ctx: RouteContext): MeetingRepository | null {
  const repository = ctx.app.meetings;
  if (!repository) sendApiError(ctx.res, 503, 'INTERNAL_ERROR', 'Past meetings need STORAGE_BACKEND=db.', false);
  return repository;
}

/** Exactly the sessions `canAccessSession` lets the caller see. */
export function ownerScope(ctx: RouteContext): OwnerScope {
  return { userId: requestUser(ctx)?.id ?? null, includeOwnerless: !ctx.app.config.authRequired };
}

/**
 * Runs a repository call. A throw is logged with `errName`/`errCode` only (SQLite and JSON errors can quote meeting
 * text or the search query) and answered as the generic 500; the router's own handler would log the whole error.
 */
export function guardRepository<T>(ctx: RouteContext, op: string, fn: () => T): { ok: true; value: T } | { ok: false } {
  try {
    return { ok: true, value: fn() };
  } catch (err) {
    const code = (err as { code?: unknown } | null)?.code;
    ctx.app.log.error('meeting repository call failed', {
      op,
      errName: err instanceof Error ? err.name : 'unknown',
      ...(typeof code === 'string' ? { errCode: code } : {}),
    });
    sendApiError(ctx.res, 500, 'INTERNAL_ERROR', 'Internal server error.', true);
    return { ok: false };
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

export function registerMeetingRoutes(router: Router): void {
  router.get('/api/sessions', (ctx) => {
    if (!assertAuthenticated(ctx)) return;
    const repository = requireRepository(ctx);
    if (!repository) return;
    let params;
    try {
      params = parseListParams(ctx.url.searchParams);
    } catch (err) {
      if (err instanceof ParamError) return void sendApiError(ctx.res, 400, 'INVALID_MESSAGE', err.message);
      throw err;
    }
    const result = guardRepository(ctx, 'list', () =>
      repository.listSessions({
        scope: ownerScope(ctx),
        limit: params.limit,
        after: params.after,
        fromMs: params.fromMs,
        toMs: params.toMs,
        language: params.language,
        loadedIds: ctx.app.sessions.loadedIds(),
      }),
    );
    if (!result.ok) return;
    const page = result.value;
    // The stored state of a session held in memory can lag (e.g. "detached"): report the live one.
    const items = page.items.map((item) => {
      const live = ctx.app.sessions.get(item.sessionId);
      return live ? { ...item, state: live.state } : item;
    });
    const body: SessionListResponse = { items, nextCursor: page.next ? encodeListCursor(page.next, params) : null };
    sendJson(ctx.res, 200, body);
  });

  router.get('/api/sessions/search', (ctx) => {
    if (!assertAuthenticated(ctx)) return;
    const repository = requireRepository(ctx);
    if (!repository) return;
    let params;
    try {
      params = parseSearchParams(ctx.url.searchParams);
    } catch (err) {
      if (err instanceof ParamError) return void sendApiError(ctx.res, 400, 'INVALID_MESSAGE', err.message);
      throw err;
    }
    const result = guardRepository(ctx, 'search', () => repository.search({ scope: ownerScope(ctx), tokens: params.tokens, limit: params.limit, after: params.after }));
    if (!result.ok) return;
    const page = result.value;
    const items: SearchHit[] = page.rows.map((row) => {
      const { snippet, highlights } = buildSnippet(row.text, params.tokens);
      return {
        sessionId: row.sessionId,
        sessionTitle: row.sessionTitle,
        sessionStartedAt: row.sessionStartedAt,
        kind: row.kind,
        segmentId: row.segmentId,
        startMs: row.startMs,
        language: row.language,
        notesField: row.notesField,
        snippet,
        highlights,
      };
    });
    const body: SearchResponse = { items, nextCursor: page.next ? encodeSearchCursor(page.next, params.tokens) : null };
    sendJson(ctx.res, 200, body);
  });

  router.patch('/api/sessions/:id', async (ctx) => {
    const view = await accessibleSession(ctx);
    if (!view) return;
    const repository = requireRepository(ctx);
    if (!repository) return;
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const parsed = await readJsonBody(ctx.req, MAX_SPEAKER_BODY_BYTES);
    if (!parsed.ok) return void sendBodyError(ctx.req, ctx.res, parsed);
    const body = parsed.value;
    if (!isRecord(body) || Object.keys(body).length !== 1 || !('title' in body)) {
      return void sendApiError(ctx.res, 400, 'INVALID_MESSAGE', 'The body must be {"title": string | null}.');
    }
    const title = normalizeTitle(body.title);
    if (!title.ok) return void sendApiError(ctx.res, 400, 'INVALID_MESSAGE', title.message);
    const updated = guardRepository(ctx, 'rename', () => {
      const current = repository.getMeta(view.sessionId);
      if (!current) return null;
      const unchanged = title.title === null ? !current.customTitle : current.customTitle && current.title === title.title;
      return unchanged ? current : repository.setTitle(view.sessionId, title.title);
    });
    if (!updated.ok) return;
    const meta = updated.value;
    if (!meta) return void sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');
    const response: SessionTitleResponse = { sessionId: view.sessionId, title: meta.title, customTitle: meta.customTitle };
    sendJson(ctx.res, 200, response);
  });

  router.delete('/api/sessions/:id', async (ctx) => {
    const view = await accessibleSession(ctx);
    if (!view) return;
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    let outcome;
    try {
      outcome = await ctx.app.meetingDeletion.deleteSession(view.sessionId, 'user');
    } catch {
      // The deletion logged the failing step (error name only). The meeting is still reachable, so a retry is safe.
      return void sendApiError(ctx.res, 500, 'INTERNAL_ERROR', 'The meeting could not be deleted. Try again.', true);
    }
    if (outcome === 'live') return void sendApiError(ctx.res, 409, 'INVALID_STATE', 'End the meeting before deleting it.');
    ctx.res.writeHead(204, { 'Cache-Control': 'no-store' });
    ctx.res.end();
  });
}
