import { MAX_SPEAKER_NAME_LENGTH } from '@p01/shared';

export type NameCheck = { ok: true; name: string } | { ok: false; reason: string };

/** U+202A-U+202E (embeddings, overrides) and U+2066-U+2069 (isolates): they can reorder text in an export. */
const BIDI_CONTROL_RE = /[\u202A-\u202E\u2066-\u2069]/u;
/** Control characters other than the whitespace ones, which are collapsed before this check. */
const CONTROL_RE = /\p{Cc}/u;

/** Invisible format characters (zero-width, LRM/RLM/ALM, U+061C, soft hyphen, BOM...) plus blank-looking fillers:
 * Hangul fillers U+115F, U+1160, U+3164, U+FFA0 and Braille blank U+2800. */
const INVISIBLE_RE = /[\p{Cf}\u115F\u1160\u3164\uFFA0\u2800]/u;
const FILLER_RE = /^[\u115F\u1160\u3164\uFFA0\u2800]$/u;
/** Something a reader can see (a mark counts: it belongs to the letter before it). */
const SHOWN_RE = /^[\p{L}\p{N}\p{P}\p{S}\p{M}]$/u;
/** A name must show at least one of these. */
const VISIBLE_RE = /[\p{L}\p{N}\p{P}\p{S}]/u;
const JOINER_RE = /^[\u200C\u200D]$/u;

const isShown = (ch: string | undefined): boolean => ch !== undefined && SHOWN_RE.test(ch) && !FILLER_RE.test(ch) && !INVISIBLE_RE.test(ch);

/**
 * Drops invisible characters. The joiners U+200C (ZWNJ) and U+200D (ZWJ) stay when they sit directly between two
 * visible characters (emoji sequences, Persian names); at the start or end, or next to another invisible
 * character, they go like the rest.
 */
function stripInvisible(text: string): string {
  const chars = Array.from(text);
  let out = '';
  for (const [i, ch] of chars.entries()) {
    if (JOINER_RE.test(ch)) {
      if (isShown(chars[i - 1]) && isShown(chars[i + 1])) out += ch;
    } else if (!INVISIBLE_RE.test(ch)) out += ch;
  }
  return out;
}

/**
 * Normalize and validate a speaker display name (ARCHITECTURE section 15.5):
 * NFC; bidi controls rejected; other invisible format characters (`\p{Cf}`: zero-width, LRM/RLM/ALM, U+061C, ...)
 * stripped, except ZWNJ/ZWJ between two visible characters; runs of whitespace (spaces, tabs, line breaks, NBSP...)
 * collapse to one space; trimmed; then control characters are rejected, at least one letter, number, punctuation
 * or symbol is required, length 1-60 code points.
 * So "Ayse\nYilmaz" becomes "Ayse Yilmaz", "A\u200Bb" becomes "Ab", and a name made only of invisible characters
 * is rejected.
 */
export function normalizeSpeakerName(input: unknown): NameCheck {
  if (typeof input !== 'string') return { ok: false, reason: 'The name must be a string.' };
  const nfc = input.normalize('NFC');
  if (BIDI_CONTROL_RE.test(nfc)) return { ok: false, reason: 'The name must not contain text direction controls.' };
  const name = stripInvisible(nfc).replace(/\s+/gu, ' ').trim();
  if (CONTROL_RE.test(name)) return { ok: false, reason: 'The name must not contain control characters.' };
  if (name === '') return { ok: false, reason: 'The name must not be empty.' };
  if (!VISIBLE_RE.test(name)) return { ok: false, reason: 'The name must contain a visible character.' };
  const length = [...name].length;
  if (length > MAX_SPEAKER_NAME_LENGTH) {
    return { ok: false, reason: `The name must be at most ${MAX_SPEAKER_NAME_LENGTH} characters.` };
  }
  return { ok: true, name };
}
