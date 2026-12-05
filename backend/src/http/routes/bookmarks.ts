import { randomUUID } from 'node:crypto';
import type { Bookmark, BookmarkResponse, BookmarksResponse } from '@p01/shared';
import type { BookmarkFailure, BookmarkResult } from '../../bookmarks/service';
import { isBookmarkClientId, isBookmarkTime, parseBookmarkNote } from '../../bookmarks/service';
import type { SessionView } from '../../session/view';
import { MAX_BOOKMARK_BODY_BYTES, readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError, sendJson } from '../respond';
import type { RouteContext, Router } from '../router';
import { accessibleSession } from '../session-access';

/*
 * Bookmark routes (ARCHITECTURE §22.4). Every route starts with the ownership check of every session route
 * (`accessibleSession`, §14.4). Mutating routes check the Origin header, the JSON content type and the body size
 * (4 KB) before anything is parsed. A running meeting is changed through its Session, which also pushes `moment.added`
 * to the connected client; a stored one directly through the service. Notes are never echoed in an error message.
 */

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (ctx: RouteContext, message: string): void => sendApiError(ctx.res, 400, 'INVALID_MESSAGE', message);
const BID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** Answers a failed bookmark call with its HTTP status. */
function answerFailure(ctx: RouteContext, failure: BookmarkFailure): void {
  switch (failure.code) {
    case 'NOT_FOUND':
      return void sendApiError(ctx.res, 404, 'NOT_FOUND', failure.message);
    case 'RATE_LIMITED':
      return void sendApiError(ctx.res, 429, 'RATE_LIMITED', failure.message, failure.retryable);
    default:
      return void bad(ctx, failure.message);
  }
}

/** The ids of a stored meeting have no running Session behind them: rules apply to its saved timeline. */
const storedTimeline = (view: SessionView) => ({ segments: view.segments, limitMs: view.durationMs });

async function readBody(ctx: RouteContext, allowed: readonly string[], shape: string): Promise<Record<string, unknown> | null> {
  const parsed = await readJsonBody(ctx.req, MAX_BOOKMARK_BODY_BYTES);
  if (!parsed.ok) {
    sendBodyError(ctx.req, ctx.res, parsed);
    return null;
  }
  const body = parsed.value;
  if (!isRecord(body) || !Object.keys(body).every((k) => allowed.includes(k))) {
    bad(ctx, shape);
    return null;
  }
  return body;
}

export function registerBookmarkRoutes(router: Router): void {
  router.get('/api/sessions/:id/bookmarks', async (ctx) => {
    const view = await accessibleSession(ctx);
    if (!view) return;
    const body: BookmarksResponse = { bookmarks: ctx.app.bookmarks.list(view.sessionId) };
    sendJson(ctx.res, 200, body);
  });

  router.post('/api/sessions/:id/bookmarks', async (ctx) => {
    // Origin first, before any lookup, so a foreign page learns nothing about which ids exist.
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const view = await accessibleSession(ctx);
    if (!view) return;
    const body = await readBody(ctx, ['clientId', 'atMs', 'note'], 'The body must be {"clientId"?: string, "atMs"?: number, "note"?: string | null}.');
    if (!body) return;
    // The client may omit the id: the server makes one, so a plain POST always creates.
    const clientId = body.clientId === undefined ? `rest-${randomUUID().replaceAll('-', '')}` : body.clientId;
    if (!isBookmarkClientId(clientId)) return void bad(ctx, 'clientId must be 1 to 64 characters of A-Z, a-z, 0-9, _ and -.');
    if (body.atMs !== undefined && !isBookmarkTime(body.atMs)) return void bad(ctx, 'atMs must be an integer >= 0.');
    const note = parseBookmarkNote(body.note);
    if (!note.ok) return void bad(ctx, note.message);

    const live = ctx.app.sessions.get(view.sessionId);
    const atMs = body.atMs as number | undefined;
    let result: BookmarkResult;
    if (live) result = live.markBookmark({ clientId, ...(atMs !== undefined ? { atMs } : {}), note: note.value });
    else if (atMs === undefined) result = { ok: false, code: 'INVALID_MESSAGE', message: 'atMs is required after the meeting.' };
    else result = ctx.app.bookmarks.create(view.sessionId, storedTimeline(view), { clientId, atMs, note: note.value });
    if (!result.ok) return void answerFailure(ctx, result);
    const response: BookmarkResponse = { bookmark: result.bookmark };
    sendJson(ctx.res, result.created ? 201 : 200, response);
  });

  router.patch('/api/sessions/:id/bookmarks/:bid', async (ctx) => {
    // Origin first, before any lookup, so a foreign page learns nothing about which ids exist.
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const view = await accessibleSession(ctx);
    if (!view) return;
    const bid = ctx.params.bid ?? '';
    if (!BID_RE.test(bid)) return void sendApiError(ctx.res, 404, 'NOT_FOUND', 'Bookmark not found.');
    const body = await readBody(ctx, ['note', 'atMs'], 'The body must be {"note"?: string | null, "atMs"?: number} with at least one field.');
    if (!body) return;
    if (body.note === undefined && body.atMs === undefined) return void bad(ctx, 'Send note, atMs or both.');
    if (body.atMs !== undefined && !isBookmarkTime(body.atMs)) return void bad(ctx, 'atMs must be an integer >= 0.');
    const note = body.note === undefined ? ({ ok: true, value: undefined } as const) : parseBookmarkNote(body.note);
    if (!note.ok) return void bad(ctx, note.message);
    const patch: { note?: string | null; atMs?: number } = {
      ...(note.value !== undefined ? { note: note.value } : {}),
      ...(body.atMs !== undefined ? { atMs: body.atMs as number } : {}),
    };
    const live = ctx.app.sessions.get(view.sessionId);
    const result = live ? live.updateBookmark(bid, patch) : ctx.app.bookmarks.update(view.sessionId, bid, storedTimeline(view), patch);
    if (!result.ok) return void answerFailure(ctx, result);
    const response: BookmarkResponse = { bookmark: result.bookmark as Bookmark };
    sendJson(ctx.res, 200, response);
  });

  router.delete('/api/sessions/:id/bookmarks/:bid', async (ctx) => {
    // Origin first, before any lookup, so a foreign page learns nothing about which ids exist.
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const view = await accessibleSession(ctx);
    if (!view) return;
    const bid = ctx.params.bid ?? '';
    if (!BID_RE.test(bid)) return void sendApiError(ctx.res, 404, 'NOT_FOUND', 'Bookmark not found.');
    const live = ctx.app.sessions.get(view.sessionId);
    const removed = live ? live.deleteBookmark(bid) : ctx.app.bookmarks.delete(view.sessionId, bid);
    if (!removed) return void sendApiError(ctx.res, 404, 'NOT_FOUND', 'Bookmark not found.');
    ctx.res.writeHead(204, { 'Cache-Control': 'no-store' });
    ctx.res.end();
  });
}
