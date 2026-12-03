import { LANGUAGE_CODES, type CreateShareDestinationRequest, type CreateShareDestinationResponse, type LanguageCode, type ShareDestinationsResponse, type ShareEvent } from '@p01/shared';
import { MAX_DESTINATIONS_PER_USER, toPublicDestination } from '../../share/destinations';
import { checkDestinationUrl } from '../../share/egress';
import { requireUser } from '../auth';
import { readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError, sendJson } from '../respond';
import type { RouteContext, Router } from '../router';
import { answerIfDisabled } from './integrations';

const isLanguage = (v: string): v is LanguageCode => (LANGUAGE_CODES as readonly string[]).includes(v);

/** Syntax and static URL checks of POST /api/destinations (§19.4). Returns an error message or the parsed request. */
export function parseDestination(raw: unknown, allowInsecureLoopback: boolean): CreateShareDestinationRequest | string {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return 'The body must be a JSON object.';
  const b = raw as Record<string, unknown>;
  if (b.kind !== 'slack_webhook' && b.kind !== 'webhook') return 'kind must be "slack_webhook" or "webhook".';
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (name.length < 1 || name.length > 80 || /[\u0000-\u001f\u007f]/.test(name)) return 'name must be 1-80 characters without control characters.';
  if (typeof b.url !== 'string' || b.url.length > 2048) return 'url must be a string of at most 2,048 characters.';
  const events = b.events;
  if (!Array.isArray(events) || events.length === 0 || new Set(events).size !== events.length || !events.every((e) => e === 'notes.ready')) {
    return 'events must be a non-empty list of supported events: "notes.ready".';
  }
  let lang: LanguageCode | undefined;
  if (b.lang !== undefined) {
    if (typeof b.lang !== 'string' || !isLanguage(b.lang)) return 'lang must be a language code.';
    lang = b.lang;
  }
  if (b.autoSend !== undefined && typeof b.autoSend !== 'boolean') return 'autoSend must be true or false.';

  const checked = checkDestinationUrl(b.url, { allowInsecureLoopback });
  if (!checked.ok) return checked.reason;
  const testLoopback = allowInsecureLoopback && checked.url.hostname === '127.0.0.1';
  if (b.kind === 'slack_webhook' && !testLoopback && (checked.url.hostname !== 'hooks.slack.com' || !checked.url.pathname.startsWith('/services/'))) {
    return 'A Slack webhook URL must look like https://hooks.slack.com/services/…';
  }
  return { kind: b.kind, name, url: checked.url.toString(), events: events as ShareEvent[], ...(lang ? { lang } : {}), autoSend: b.autoSend === true };
}

async function body(ctx: RouteContext): Promise<unknown | undefined> {
  const parsed = await readJsonBody(ctx.req);
  if (parsed.ok) return parsed.value;
  sendBodyError(ctx.req, ctx.res, parsed);
  return undefined;
}

export function registerDestinationRoutes(router: Router): void {
  router.post('/api/destinations', async (ctx) => {
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const user = requireUser(ctx);
    if (!user || answerIfDisabled(ctx)) return;
    const raw = await body(ctx);
    if (raw === undefined) return;
    const parsed = parseDestination(raw, ctx.app.share.egressOptions.allowInsecureLoopback === true);
    if (typeof parsed === 'string') {
      sendApiError(ctx.res, 400, 'INVALID_MESSAGE', parsed);
      return;
    }
    const store = ctx.app.share.destinations!;
    if (store.count(user.id) >= MAX_DESTINATIONS_PER_USER) {
      sendApiError(ctx.res, 409, 'INVALID_STATE', `At most ${MAX_DESTINATIONS_PER_USER} destinations are allowed.`);
      return;
    }
    const { row, secret } = store.create(user.id, parsed);
    ctx.app.log.info('destination created', { destinationId: row.id, kind: row.kind });
    const response: CreateShareDestinationResponse = { destination: toPublicDestination(row), ...(secret ? { secret } : {}) };
    sendJson(ctx.res, 201, response);
  });

  router.get('/api/destinations', (ctx) => {
    const user = requireUser(ctx);
    if (!user || answerIfDisabled(ctx)) return;
    const response: ShareDestinationsResponse = { destinations: ctx.app.share.destinations!.list(user.id).map(toPublicDestination) };
    sendJson(ctx.res, 200, response);
  });

  router.delete('/api/destinations/:id', (ctx) => {
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    const user = requireUser(ctx);
    if (!user || answerIfDisabled(ctx)) return;
    if (!ctx.app.share.destinations!.delete(user.id, ctx.params.id ?? '')) {
      sendApiError(ctx.res, 404, 'NOT_FOUND', 'Destination not found.');
      return;
    }
    ctx.res.writeHead(204, { 'Cache-Control': 'no-store' });
    ctx.res.end();
  });
}
