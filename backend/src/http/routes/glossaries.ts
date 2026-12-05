import {
  MAX_GLOSSARIES_PER_USER,
  type Glossary,
  type GlossariesResponse,
  type GlossaryEntry,
  type GlossaryResponse,
} from '@p01/shared';
import { csvToEntries, entriesToCsv } from '../../glossary/csv';
import { normalizeGlossaryEntries, normalizeGlossaryName } from '../../glossary/validate';
import { assertAuthenticated, canAccessSession } from '../access';
import { requestUser } from '../auth';
import { MAX_GLOSSARY_BODY_BYTES, readJsonBody, requireAllowedOrigin, sendBodyError } from '../body';
import { sendApiError, sendJson, sendText } from '../respond';
import type { RouteContext, Router } from '../router';

/*
 * Glossary routes (ARCHITECTURE §22.2). Owner-scoped like sessions (§14.4): 401 for an anonymous caller when
 * AUTH_REQUIRED=true; the same 404 for an unknown id and for another user's glossary. Mutating routes check the Origin
 * header, the JSON content type and the body size before anything is parsed. Entries, names and CSV text are never
 * logged and never echoed in an error message.
 */

const ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (ctx: RouteContext, message: string): void => sendApiError(ctx.res, 400, 'INVALID_MESSAGE', message);

/** The glossary of `:id` if the caller may see it; answers 404 otherwise. */
function accessible(ctx: RouteContext): Glossary | null {
  const id = ctx.params.id ?? '';
  const glossary = ID_RE.test(id) ? ctx.app.glossaries.get(id) : null;
  if (!glossary || !canAccessSession(glossary.ownerId, requestUser(ctx), ctx.app.config.authRequired)) {
    sendApiError(ctx.res, 404, 'NOT_FOUND', 'Glossary not found.');
    return null;
  }
  return glossary;
}

type Body = { name: string; entries: GlossaryEntry[] };

/** Read and validate `{name, entries}` or `{name, csv}`. Answers and returns null on failure. */
async function readWriteBody(ctx: RouteContext): Promise<Body | null> {
  const parsed = await readJsonBody(ctx.req, MAX_GLOSSARY_BODY_BYTES);
  if (!parsed.ok) {
    sendBodyError(ctx.req, ctx.res, parsed);
    return null;
  }
  const body = parsed.value;
  if (!isRecord(body) || !Object.keys(body).every((k) => k === 'name' || k === 'entries' || k === 'csv')) {
    bad(ctx, 'The body must be {"name": string, "entries": [...]} or {"name": string, "csv": string}.');
    return null;
  }
  const name = normalizeGlossaryName(body.name);
  if (!name.ok) {
    bad(ctx, name.message);
    return null;
  }
  if ((body.entries === undefined) === (body.csv === undefined)) {
    bad(ctx, 'Send exactly one of "entries" and "csv".');
    return null;
  }
  let raw: unknown = body.entries;
  if (body.csv !== undefined) {
    if (typeof body.csv !== 'string') {
      bad(ctx, 'csv must be a string.');
      return null;
    }
    const csv = csvToEntries(body.csv);
    if (!csv.ok) {
      bad(ctx, csv.message);
      return null;
    }
    raw = csv.value;
  }
  const entries = normalizeGlossaryEntries(raw);
  if (!entries.ok) {
    bad(ctx, entries.message);
    return null;
  }
  return { name: name.value, entries: entries.value };
}

export function registerGlossaryRoutes(router: Router): void {
  router.get('/api/glossaries', (ctx) => {
    if (!assertAuthenticated(ctx)) return;
    const user = requestUser(ctx);
    const body: GlossariesResponse = {
      glossaries: ctx.app.glossaries.list({ userId: user?.id ?? null, includeOwnerless: !ctx.app.config.authRequired }),
    };
    sendJson(ctx.res, 200, body);
  });

  router.post('/api/glossaries', async (ctx) => {
    // Origin first, before any lookup, so a foreign page learns nothing about which ids exist.
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    if (!assertAuthenticated(ctx)) return;
    const body = await readWriteBody(ctx);
    if (!body) return;
    const ownerId = requestUser(ctx)?.id ?? null;
    if (ctx.app.glossaries.countOwnedBy(ownerId) >= MAX_GLOSSARIES_PER_USER) {
      return void sendApiError(ctx.res, 409, 'INVALID_STATE', `You can have at most ${MAX_GLOSSARIES_PER_USER} glossaries. Delete one first.`);
    }
    const glossary = ctx.app.glossaries.create(ownerId, body.name, body.entries);
    const response: GlossaryResponse = { glossary };
    sendJson(ctx.res, 201, response);
  });

  router.get('/api/glossaries/:id', (ctx) => {
    if (!assertAuthenticated(ctx)) return;
    const glossary = accessible(ctx);
    if (!glossary) return;
    const format = ctx.url.searchParams.get('format');
    if (format === 'csv') {
      sendText(ctx.res, 200, 'text/csv; charset=utf-8', entriesToCsv(glossary.entries), {
        'Content-Disposition': `attachment; filename="glossary-${glossary.id.slice(0, 8)}.csv"`,
      });
      return;
    }
    if (format !== null && format !== 'json') return void bad(ctx, 'format must be "json" or "csv".');
    const response: GlossaryResponse = { glossary };
    sendJson(ctx.res, 200, response);
  });

  router.put('/api/glossaries/:id', async (ctx) => {
    // Origin first, before any lookup, so a foreign page learns nothing about which ids exist.
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    if (!assertAuthenticated(ctx)) return;
    const existing = accessible(ctx);
    if (!existing) return;
    const body = await readWriteBody(ctx);
    if (!body) return;
    const glossary = ctx.app.glossaries.update(existing.id, body.name, body.entries);
    if (!glossary) return void sendApiError(ctx.res, 404, 'NOT_FOUND', 'Glossary not found.');
    const response: GlossaryResponse = { glossary };
    sendJson(ctx.res, 200, response);
  });

  router.delete('/api/glossaries/:id', (ctx) => {
    // Origin first, before any lookup, so a foreign page learns nothing about which ids exist.
    if (!requireAllowedOrigin(ctx.req, ctx.res, ctx.app)) return;
    if (!assertAuthenticated(ctx)) return;
    const glossary = accessible(ctx);
    if (!glossary) return;
    ctx.app.glossaries.delete(glossary.id);
    ctx.res.writeHead(204, { 'Cache-Control': 'no-store' });
    ctx.res.end();
  });
}
