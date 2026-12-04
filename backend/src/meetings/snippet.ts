import { foldWithOffsets } from './search-text';

export const SNIPPET_WHOLE_LIMIT = 200;
export const SNIPPET_WINDOW = 160;
export const SNIPPET_LEAD = 40;
export const SNIPPET_MAX_HIGHLIGHTS = 10;

export interface Snippet {
  /** Plain text (never HTML). */
  snippet: string;
  /** [start, end) in UTF-16 units of `snippet`, ascending, non-overlapping. */
  highlights: Array<[number, number]>;
}

const WORD_RE = /[\p{L}\p{N}]+/gu;
const WORD_CHAR_RE = /^[\p{L}\p{N}\p{M}]$/u;

/** Is the code point that contains UTF-16 index `i` of `text` part of a word (letter, digit, mark)? */
function wordCharAt(text: string, i: number): boolean {
  if (i < 0 || i >= text.length) return false;
  const lead = i > 0 && isLow(text.charCodeAt(i)) && isHigh(text.charCodeAt(i - 1)) ? i - 1 : i;
  const cp = text.codePointAt(lead);
  return cp !== undefined && WORD_CHAR_RE.test(String.fromCodePoint(cp));
}
const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Original [start, end) ranges of the words of `text` that start with one of the (folded) tokens, ascending. */
export function findMatches(text: string, tokens: readonly string[]): Array<[number, number]> {
  const fold = foldWithOffsets(text);
  const out: Array<[number, number]> = [];
  for (const m of fold.text.matchAll(WORD_RE)) {
    const word = m[0];
    if (!tokens.some((t) => word.startsWith(t))) continue;
    const first = m.index;
    const last = m.index + word.length - 1;
    let start = fold.starts[first]!;
    let end = fold.ends[last]!;
    // Folding drops combining marks; keep the ones that trail the word.
    while (end < text.length && wordCharAt(text, end) && /^\p{M}/u.test(text.slice(end, end + 2))) {
      end += text.codePointAt(end)! > 0xffff ? 2 : 1;
    }
    if (out.length > 0 && start < out[out.length - 1]![1]) start = out[out.length - 1]![1];
    if (end > start) out.push([start, end]);
  }
  return out;
}

/**
 * Cut a snippet around the first match and compute the highlight ranges (ARCHITECTURE §20.10).
 * `tokens` are the folded query tokens from `searchTokens`.
 */
export function buildSnippet(text: string, tokens: readonly string[]): Snippet {
  const matches = findMatches(text, tokens);
  if (text.length <= SNIPPET_WHOLE_LIMIT) {
    return { snippet: text, highlights: matches.slice(0, SNIPPET_MAX_HIGHLIGHTS) };
  }
  const firstStart = matches.length > 0 ? matches[0]![0] : 0;
  let start = Math.max(0, firstStart - SNIPPET_LEAD);
  let end = Math.min(text.length, start + SNIPPET_WINDOW);
  // Widen to word boundaries (never split a word or a surrogate pair).
  while (start > 0 && (wordCharAt(text, start - 1) && wordCharAt(text, start) || isLow(text.charCodeAt(start)))) start--;
  while (end < text.length && (wordCharAt(text, end - 1) && wordCharAt(text, end) || isLow(text.charCodeAt(end)))) end++;
  const head = start > 0 ? '…' : '';
  const tail = end < text.length ? '…' : '';
  const shift = head.length - start;
  const highlights: Array<[number, number]> = [];
  for (const [s, e] of matches) {
    if (s < start || e > end) continue;
    highlights.push([s + shift, e + shift]);
    if (highlights.length === SNIPPET_MAX_HIGHLIGHTS) break;
  }
  return { snippet: head + text.slice(start, end) + tail, highlights };
}
