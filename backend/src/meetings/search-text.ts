import { MAX_SEARCH_QUERY_LENGTH } from '@p01/shared';

/** Tokens of a query: at most this many are kept. */
export const MAX_SEARCH_TOKENS = 8;
/** Tokens shorter than this (in code points) are dropped. */
export const MIN_TOKEN_LENGTH = 2;

const MARK_RE = /\p{M}/gu;
const WORD_RE = /[\p{L}\p{N}]+/gu;

/** Fold one code point (see ARCHITECTURE 20.4). Pure and independent of its neighbours. */
function foldCodePoint(cp: string): string {
  if (cp === 'ı') return 'i'; // dotless i
  if (cp === 'ـ') return ''; // Arabic tatweel
  if (cp === 'ٱ') return 'ا'; // alef wasla -> alef
  if (cp === 'ى') return 'ي'; // alef maksura -> yeh
  return cp.normalize('NFD').replace(MARK_RE, '').toLowerCase();
}

/** A folded string plus, for every UTF-16 unit of `text`, the original UTF-16 range it came from. */
export interface FoldMap {
  text: string;
  /** starts[i] / ends[i]: original [start, end) of folded unit i. */
  starts: number[];
  ends: number[];
}

/** Fold `text` and remember where every folded UTF-16 unit came from (for highlighting). */
export function foldWithOffsets(text: string): FoldMap {
  let out = '';
  const starts: number[] = [];
  const ends: number[] = [];
  let pos = 0;
  for (const cp of text) {
    const end = pos + cp.length;
    const folded = foldCodePoint(cp);
    if (folded === '' && starts.length > 0) {
      // A dropped mark or tatweel belongs to the unit before it, so a highlight never ends inside a letter.
      for (let j = ends.length - 1; j >= 0 && ends[j] === pos; j--) ends[j] = end;
    }
    for (let i = 0; i < folded.length; i++) {
      starts.push(pos);
      ends.push(end);
    }
    out += folded;
    pos = end;
  }
  return { text: out, starts, ends };
}

/**
 * Search normalisation: the FTS index only ever sees this form. All four Turkish I forms fold to `i`,
 * diacritics, Arabic harakat/tatweel/hamza forms are removed, everything is lower-cased.
 */
export function foldForSearch(text: string): string {
  let out = '';
  for (const cp of text) out += foldCodePoint(cp);
  return out;
}

export type SearchTokensFailure = 'empty' | 'too_long' | 'no_tokens';
export type SearchTokensResult =
  | { ok: true; tokens: string[] }
  | { ok: false; reason: SearchTokensFailure; message: string };

/** Split a user query into folded tokens (ARCHITECTURE 20.4). */
export function searchTokens(q: string): SearchTokensResult {
  const trimmed = q.trim();
  const length = [...trimmed].length;
  if (length === 0) return { ok: false, reason: 'empty', message: 'q is required' };
  if (length > MAX_SEARCH_QUERY_LENGTH) {
    return { ok: false, reason: 'too_long', message: `q must be at most ${MAX_SEARCH_QUERY_LENGTH} characters` };
  }
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const m of foldForSearch(trimmed).matchAll(WORD_RE)) {
    const token = m[0];
    if ([...token].length < MIN_TOKEN_LENGTH || seen.has(token)) continue;
    seen.add(token);
    tokens.push(token);
    if (tokens.length === MAX_SEARCH_TOKENS) break;
  }
  if (tokens.length === 0) {
    return { ok: false, reason: 'no_tokens', message: 'q must contain a word of at least 2 letters or digits' };
  }
  return { ok: true, tokens };
}

/** FTS5 expression: every token a quoted prefix term, space separated (AND). Tokens hold letters and digits only. */
export function toFtsQuery(tokens: readonly string[]): string {
  return tokens.map((t) => `"${t.replaceAll('"', '""')}"*`).join(' ');
}
