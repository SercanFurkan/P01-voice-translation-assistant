/**
 * Splits a plain-text snippet into plain and marked parts from the server's highlight ranges.
 * Ranges are [start, end) in UTF-16 code units of the snippet (docs/ARCHITECTURE.md §20.10), the
 * same unit as `String.prototype.slice`, so no case mapping or normalisation happens here:
 * that is what keeps "İstanbul" / "istanbul" on the right characters (toLocaleLowerCase('tr')
 * can change string length). Invalid ranges are dropped, never thrown on.
 */
export interface SnippetPart {
  text: string;
  mark: boolean;
}

const isLowSurrogate = (code: number) => code >= 0xdc00 && code <= 0xdfff;
const isHighSurrogate = (code: number) => code >= 0xd800 && code <= 0xdbff;

export function splitSnippet(snippet: string, ranges: ReadonlyArray<readonly [number, number]>): SnippetPart[] {
  const parts: SnippetPart[] = [];
  let cursor = 0;
  for (const [rawStart, rawEnd] of ranges) {
    if (!Number.isInteger(rawStart) || !Number.isInteger(rawEnd)) continue;
    if (rawStart < cursor) continue; // overlaps the previous mark: the contract says it cannot, so ignore it
    let start = rawStart;
    let end = Math.min(rawEnd, snippet.length);
    if (start >= end) continue;
    // Never cut an emoji or other surrogate pair in half.
    if (start > 0 && isLowSurrogate(snippet.charCodeAt(start)) && isHighSurrogate(snippet.charCodeAt(start - 1))) start -= 1;
    if (end < snippet.length && isLowSurrogate(snippet.charCodeAt(end)) && isHighSurrogate(snippet.charCodeAt(end - 1))) end += 1;
    if (start < cursor) start = cursor;
    if (start > cursor) parts.push({ text: snippet.slice(cursor, start), mark: false });
    parts.push({ text: snippet.slice(start, end), mark: true });
    cursor = end;
  }
  if (cursor < snippet.length) parts.push({ text: snippet.slice(cursor), mark: false });
  return parts;
}
