import { MAX_SESSION_TITLE_LENGTH } from '@p01/shared';

export type TitleResult = { ok: true; title: string | null } | { ok: false; message: string };

/** Bidi controls: LRE RLE PDF LRO RLO and LRI RLI FSI PDI. */
const BIDI_RE = /[‪-‮⁦-⁩]/;
const CONTROL_RE = /\p{Cc}/u;
/** Invisible format characters (zero-width space, BOM, soft hyphen, word joiner, ...) except ZWNJ and ZWJ (Persian, emoji
 *  sequences). Bidi controls are the \p{Cf} subset rejected earlier with their own message. */
const FORMAT_RE = /(?![\u200C\u200D])\p{Cf}/u;
/** A valid emoji tag sequence (subdivision flag such as England): WAVING BLACK FLAG, tag letters, CANCEL TAG. */
const TAG_SEQUENCE_RE = /\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}/gu;

/**
 * Validate and normalise a user-set meeting title (ARCHITECTURE §20.10).
 * `null` clears the title. A string is NFC-normalised, whitespace runs collapse to one space, the result is
 * trimmed; control and bidi characters and lengths outside 1..120 code points are rejected.
 * Messages never echo the value.
 */
export function normalizeTitle(value: unknown): TitleResult {
  if (value === null) return { ok: true, title: null };
  if (typeof value !== 'string') return { ok: false, message: 'title must be a string or null.' };
  const nfc = value.normalize('NFC');
  if (BIDI_RE.test(nfc)) return { ok: false, message: 'title must not contain bidirectional control characters.' };
  // Every \p{Cc} character is rejected, tabs and line breaks included (a title is one line).
  if (CONTROL_RE.test(nfc)) return { ok: false, message: 'title must not contain control characters.' };
  // Tag characters are allowed only inside a complete tag sequence; lone or unterminated ones are rejected here.
  if (FORMAT_RE.test(nfc.replace(TAG_SEQUENCE_RE, '\u{1F3F4}'))) return { ok: false, message: 'title must not contain invisible format characters.' };
  const title = nfc.replace(/\s+/gu, ' ').trim();
  const length = [...title].length;
  if (length < 1 || length > MAX_SESSION_TITLE_LENGTH) {
    return { ok: false, message: `title must be 1 to ${MAX_SESSION_TITLE_LENGTH} characters.` };
  }
  return { ok: true, title };
}
