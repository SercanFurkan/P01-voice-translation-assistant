import { createHash } from 'node:crypto';
import {
  LANGUAGE_CODES, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT, SESSION_LIST_DEFAULT_LIMIT, SESSION_LIST_MAX_LIMIT,
  type LanguageCode,
} from '@p01/shared';
import { isValidSessionId } from '../storage/session-store';
import { searchTokens } from './search-text';
import type { ListCursor, SearchCursor } from './repository';

/** A bad query parameter. The message names the parameter and never echoes its value. */
export class ParamError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ParamError';
  }
}

const CURSOR_ERROR = 'cursor is invalid for this query.';
const DAY_MS = 86_400_000;

/** The value of a query parameter given at most once; null when absent. */
function single(params: URLSearchParams, name: string): string | null {
  const all = params.getAll(name);
  if (all.length > 1) throw new ParamError(`${name} must be given only once.`);
  return all.length === 0 ? null : all[0]!;
}

function parseLimit(params: URLSearchParams, def: number, max: number): number {
  const raw = single(params, 'limit');
  if (raw === null) return def;
  if (!/^\d{1,6}$/.test(raw)) throw new ParamError(`limit must be an integer between 1 and ${max}.`);
  const n = Number(raw);
  if (n < 1 || n > max) throw new ParamError(`limit must be an integer between 1 and ${max}.`);
  return n;
}

function validYmd(y: number, m: number, d: number): boolean {
  // Years below 1000 are refused: Date.UTC maps 0..99 to 19xx.
  if (y < 1000 || m < 1 || m > 12 || d < 1) return false;
  return d <= new Date(Date.UTC(y, m, 0)).getUTCDate();
}

const DATE_ONLY_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATE_TIME_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(Z|[+-]\d{2}:\d{2})$/;

/** `YYYY-MM-DD` (00:00 UTC) or an ISO-8601 date-time with Z or an offset. Null when malformed. */
export function parseDateParam(raw: string): { ms: number; dateOnly: boolean } | null {
  const d = DATE_ONLY_RE.exec(raw);
  if (d) {
    const [y, m, day] = [Number(d[1]), Number(d[2]), Number(d[3])];
    if (!validYmd(y, m, day)) return null;
    return { ms: Date.UTC(y, m - 1, day), dateOnly: true };
  }
  const t = DATE_TIME_RE.exec(raw);
  if (!t) return null;
  const [y, m, day, hh, mm] = [Number(t[1]), Number(t[2]), Number(t[3]), Number(t[4]), Number(t[5])];
  const ss = t[6] === undefined ? 0 : Number(t[6]);
  if (!validYmd(y, m, day) || hh > 23 || mm > 59 || ss > 59) return null;
  const offset = t[7]!;
  if (offset !== 'Z') {
    const oh = Number(offset.slice(1, 3));
    const om = Number(offset.slice(4, 6));
    if (oh > 23 || om > 59) return null;
  }
  const ms = Date.parse(raw);
  return Number.isNaN(ms) ? null : { ms, dateOnly: false };
}

function sha16(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

function encodeCursor(obj: Record<string, unknown>): string {
  return Buffer.from(JSON.stringify(obj), 'utf8').toString('base64url');
}

function decodeCursorObject(raw: string, kind: 'list' | 'search', hash: string): Record<string, unknown> {
  if (!/^[A-Za-z0-9_-]+$/.test(raw) || raw.length > 1024) throw new ParamError(CURSOR_ERROR);
  let obj: unknown;
  try {
    obj = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8'));
  } catch {
    throw new ParamError(CURSOR_ERROR);
  }
  if (typeof obj !== 'object' || obj === null || Array.isArray(obj)) throw new ParamError(CURSOR_ERROR);
  const o = obj as Record<string, unknown>;
  const safeInt = (v: unknown) => typeof v === 'number' && Number.isSafeInteger(v);
  if (o.v !== 1 || o.k !== kind || !safeInt(o.t) || typeof o.i !== 'string' || !isValidSessionId(o.i) || o.f !== hash) {
    throw new ParamError(CURSOR_ERROR);
  }
  return o;
}

/* ---- list ---- */

export interface ListFilters {
  fromMs: number | null;
  toMs: number | null;
  language: LanguageCode | null;
}
export interface ListParams extends ListFilters {
  limit: number;
  after: ListCursor | null;
}

export function listFilterHash(f: ListFilters): string {
  return sha16(JSON.stringify([f.fromMs, f.toMs, f.language]));
}

export function encodeListCursor(c: ListCursor, f: ListFilters): string {
  return encodeCursor({ v: 1, k: 'list', t: c.startedAtMs, i: c.sessionId, f: listFilterHash(f) });
}

/** Parse GET /api/sessions query parameters (ARCHITECTURE §20.10). Throws {@link ParamError}. */
export function parseListParams(params: URLSearchParams): ListParams {
  const limit = parseLimit(params, SESSION_LIST_DEFAULT_LIMIT, SESSION_LIST_MAX_LIMIT);
  const rawFrom = single(params, 'from');
  const rawTo = single(params, 'to');
  const rawLanguage = single(params, 'language');
  const rawCursor = single(params, 'cursor');

  let fromMs: number | null = null;
  if (rawFrom !== null) {
    const p = parseDateParam(rawFrom);
    if (!p) throw new ParamError('from must be YYYY-MM-DD or an ISO-8601 date-time with Z or an offset.');
    fromMs = p.ms;
  }
  let toMs: number | null = null;
  if (rawTo !== null) {
    const p = parseDateParam(rawTo);
    if (!p) throw new ParamError('to must be YYYY-MM-DD or an ISO-8601 date-time with Z or an offset.');
    toMs = p.dateOnly ? p.ms + DAY_MS : p.ms;
  }
  if (fromMs !== null && toMs !== null && fromMs >= toMs) throw new ParamError('from must be before to.');

  let language: LanguageCode | null = null;
  if (rawLanguage !== null) {
    if (!(LANGUAGE_CODES as readonly string[]).includes(rawLanguage)) {
      throw new ParamError(`language must be one of ${LANGUAGE_CODES.join(', ')}.`);
    }
    language = rawLanguage as LanguageCode;
  }

  const filters: ListFilters = { fromMs, toMs, language };
  let after: ListCursor | null = null;
  if (rawCursor !== null) {
    const o = decodeCursorObject(rawCursor, 'list', listFilterHash(filters));
    after = { startedAtMs: o.t as number, sessionId: o.i as string };
  }
  return { ...filters, limit, after };
}

/* ---- search ---- */

export interface SearchParams {
  tokens: string[];
  limit: number;
  after: SearchCursor | null;
}

export function searchFilterHash(tokens: readonly string[]): string {
  return sha16(tokens.join(' '));
}

export function encodeSearchCursor(c: SearchCursor, tokens: readonly string[]): string {
  return encodeCursor({ v: 1, k: 'search', t: c.startedAtMs, i: c.sessionId, o: c.ord, d: c.docId, f: searchFilterHash(tokens) });
}

/** Parse GET /api/sessions/search query parameters. Throws {@link ParamError}. */
export function parseSearchParams(params: URLSearchParams): SearchParams {
  const rawQ = single(params, 'q');
  const limit = parseLimit(params, SEARCH_DEFAULT_LIMIT, SEARCH_MAX_LIMIT);
  const rawCursor = single(params, 'cursor');
  if (rawQ === null) throw new ParamError('q is required.');
  const parsed = searchTokens(rawQ);
  if (!parsed.ok) throw new ParamError(parsed.message.endsWith('.') ? parsed.message : `${parsed.message}.`);
  let after: SearchCursor | null = null;
  if (rawCursor !== null) {
    const o = decodeCursorObject(rawCursor, 'search', searchFilterHash(parsed.tokens));
    if (!Number.isSafeInteger(o.o) || !Number.isSafeInteger(o.d)) throw new ParamError(CURSOR_ERROR);
    after = { startedAtMs: o.t as number, sessionId: o.i as string, ord: o.o as number, docId: o.d as number };
  }
  return { tokens: parsed.tokens, limit, after };
}
