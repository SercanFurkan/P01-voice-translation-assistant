export type LineResult = { ok: true; value: string } | { ok: false; message: string };

/** Bidi controls: LRE RLE PDF LRO RLO and LRI RLI FSI PDI. */
const BIDI_RE = /[‪-‮⁦-⁩]/;
const CONTROL_RE = /\p{Cc}/u;
/** Invisible format characters (zero-width space, BOM, soft hyphen, word joiner, ...) except ZWNJ and ZWJ (Persian, emoji
 *  sequences). Bidi controls are the \p{Cf} subset rejected earlier with their own message. */
const FORMAT_RE = /(?![\u200C\u200D])\p{Cf}/u;
/** A valid emoji tag sequence (subdivision flag such as England): WAVING BLACK FLAG, tag letters, CANCEL TAG. */
const TAG_SEQUENCE_RE = /\u{1F3F4}[\u{E0020}-\u{E007E}]+\u{E007F}/gu;

/**
 * One line of user text (meeting titles, glossary terms, bookmark notes; ARCHITECTURE §20.10, §22). NFC-normalised,
 * whitespace runs collapse to one space, trimmed. Control and bidi characters, lone tag characters and invisible format
 * characters are rejected; `min..max` is counted in code points. Messages name `label` and never echo the value.
 */
export function normalizeLine(value: string, label: string, min: number, max: number): LineResult {
  const nfc = value.normalize('NFC');
  if (BIDI_RE.test(nfc)) return { ok: false, message: `${label} must not contain bidirectional control characters.` };
  // Every \p{Cc} character is rejected, tabs and line breaks included (one line).
  if (CONTROL_RE.test(nfc)) return { ok: false, message: `${label} must not contain control characters.` };
  // Tag characters are allowed only inside a complete tag sequence; lone or unterminated ones are rejected here.
  if (FORMAT_RE.test(nfc.replace(TAG_SEQUENCE_RE, '\u{1F3F4}'))) return { ok: false, message: `${label} must not contain invisible format characters.` };
  const line = nfc.replace(/\s+/gu, ' ').trim();
  const length = [...line].length;
  if (length < min || length > max) return { ok: false, message: min === 0 ? `${label} must be at most ${max} characters.` : `${label} must be ${min} to ${max} characters.` };
  return { ok: true, value: line };
}
