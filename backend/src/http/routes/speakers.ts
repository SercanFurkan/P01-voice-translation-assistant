import type { SpeakerMergeRequest, SpeakerRenameRequest, SpeakersChangedResponse, SpeakersResponse } from '@p01/shared';
import type { SpeakerChangeResult } from '../../session/session';
import { SPEAKER_ID_RE } from '../../speakers/registry';
import { MAX_SPEAKER_BODY_BYTES, readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError, sendJson } from '../respond';
import type { RouteContext, Router } from '../router';
import { accessibleSession, accessibleSessionId } from '../session-access';

/*
 * Speaker routes (ARCHITECTURE §17.5). Every route starts with the ownership check of every session route
 * (`accessibleSession`, §14.4): 401 for an anonymous caller when AUTH_REQUIRED=true, and the same 404 for a
 * malformed or unknown id and for another user's session. Mutating routes also check the Origin header, the JSON
 * content type and the body size before anything is parsed.
 */

const notFound = (ctx: RouteContext): void => sendApiError(ctx.res, 404, 'NOT_FOUND', 'Session not found.');

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Checks every key of `body` is one of `allowed`. */
const onlyKeys = (body: Record<string, unknown>, allowed: readonly string[]): boolean => Object.keys(body).every((k) => allowed.includes(k));

const bad = (ctx: RouteContext, message: string): void => sendApiError(ctx.res, 400, 'INVALID_MESSAGE', message);

/** Maps a failed session-manager call or registry result to the §17.5 status codes. Returns true if it answered. */
function answerFailure(ctx: RouteContext, result: SpeakerChangeResult | 'not_found' | 'shutting_down'): result is 'not_found' | 'shutting_down' | Extract<SpeakerChangeResult, { ok: false }> {
  if (result === 'not_found') {
    notFound(ctx);
    return true;
  }
  if (result === 'shutting_down') {
    sendApiError(ctx.res, 409, 'INVALID_STATE', 'The server is shutting down.', true);
    return true;
  }
  if (result.ok) return false;
  switch (result.code) {
    case 'not_found':
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Speaker not found.');
      break;
    case 'merged':
    case 'already_merged':
      sendApiError(ctx.res, 409, 'INVALID_STATE', result.reason);
      break;
    default:
      // invalid_name, empty, too_many, malformed, self, cycle
      bad(ctx, result.reason);
  }
  return true;
}

function sendChanged(ctx: RouteContext, result: Extract<SpeakerChangeResult, { ok: true }>): void {
  const body: SpeakersChangedResponse = { speakers: result.speakers, notesStale: result.notesStale };
  sendJson(ctx.res, 200, body);
}

export function registerSpeakerRoutes(router: Router): void {
  router.get('/api/sessions/:id/speakers', async (ctx) => {
    const view = await accessibleSession(ctx);
    if (!view) return;
    const body: SpeakersResponse = { speakers: view.speakers };
    sendJson(ctx.res, 200, body);
  });

  router.patch('/api/sessions/:id/speakers/:speakerId', async (ctx) => {
    const id = await accessibleSessionId(ctx);
    if (id === null) return;
    const speakerId = ctx.params.speakerId ?? '';
    if (!SPEAKER_ID_RE.test(speakerId)) {
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Speaker not found.');
      return;
    }
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const parsed = await readJsonBody(ctx.req, MAX_SPEAKER_BODY_BYTES);
    if (!parsed.ok) {
      sendBodyError(ctx.req, ctx.res, parsed);
      return;
    }
    const body = parsed.value;
    if (!isRecord(body) || !onlyKeys(body, ['displayName'])) {
      bad(ctx, 'The body must be {"displayName": string | null}.');
      return;
    }
    const { displayName } = body as Partial<SpeakerRenameRequest>;
    if (displayName !== null && typeof displayName !== 'string') {
      bad(ctx, 'displayName must be a string or null.');
      return;
    }
    const result = await ctx.app.sessions.renameSpeaker(id, speakerId, displayName);
    if (answerFailure(ctx, result)) return;
    sendChanged(ctx, result as Extract<SpeakerChangeResult, { ok: true }>);
  });

  router.post('/api/sessions/:id/speakers/merge', async (ctx) => {
    const id = await accessibleSessionId(ctx);
    if (id === null) return;
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const parsed = await readJsonBody(ctx.req, MAX_SPEAKER_BODY_BYTES);
    if (!parsed.ok) {
      sendBodyError(ctx.req, ctx.res, parsed);
      return;
    }
    const body = parsed.value;
    if (!isRecord(body) || !onlyKeys(body, ['from', 'into'])) {
      bad(ctx, 'The body must be {"from": string[], "into": string}.');
      return;
    }
    const { from, into } = body as Partial<Record<keyof SpeakerMergeRequest, unknown>>;
    if (!Array.isArray(from) || !from.every((f) => typeof f === 'string') || typeof into !== 'string') {
      bad(ctx, '"from" must be an array of speaker ids and "into" a speaker id.');
      return;
    }
    const result = await ctx.app.sessions.mergeSpeakers(id, from as string[], into);
    if (answerFailure(ctx, result)) return;
    sendChanged(ctx, result as Extract<SpeakerChangeResult, { ok: true }>);
  });
}
