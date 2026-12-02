import { MAX_SPEAKER_NAME_LENGTH } from '@p01/shared';

export type NameCheck = { ok: true; name: string } | { ok: false; reason: string };

/** U+202A-U+202E (embeddings, overrides) and U+2066-U+2069 (isolates): they can reorder text in an export. */
const BIDI_CONTROL_RE = /[‪-‮⁦-⁩]/u;
/** Control characters other than the whitespace ones, which are collapsed before this check. */
const CONTROL_RE = /\p{Cc}/u;

/** Invisible format characters (zero-width, LRM/RLM/ALM, U+061C, soft hyphen, BOM...) plus blank-looking fillers. */
const INVISIBLE_RE = /[\p{Cf}ᅟᅠㅤﾠ⠀]/gu;
/** A name must show at least one of these. */
const VISIBLE_RE = /[\p{L}\p{N}\p{P}\p{S}]/u;

/**
 * Normalize and validate a speaker display name (ARCHITECTURE §15.5):
 * NFC; bidi controls rejected; other invisible format characters (`\p{Cf}`: zero-width, LRM/RLM/ALM, U+061C, ...)
 * stripped; runs of whitespace (spaces, tabs, line breaks, NBSP...) collapse to one space; trimmed; then control
 * characters are rejected, at least one letter, number, punctuation or symbol is required, length 1-60 code points.
 * So "Ayse
Yilmaz" becomes "Ayse Yilmaz", "A​b" becomes "Ab", and a name made only of invisible characters is rejected.
 */
export function normalizeSpeakerName(input: unknown): NameCheck {
  if (typeof input !== 'string') return { ok: false, reason: 'The name must be a string.' };
  const nfc = input.normalize('NFC');
  if (BIDI_CONTROL_RE.test(nfc)) return { ok: false, reason: 'The name must not contain text direction controls.' };
  const name = nfc.replace(INVISIBLE_RE, '').replace(/\s+/gu, ' ').trim();
  if (CONTROL_RE.test(name)) return { ok: false, reason: 'The name must not contain control characters.' };
  if (name === '') return { ok: false, reason: 'The name must not be empty.' };
  if (!VISIBLE_RE.test(name)) return { ok: false, reason: 'The name must contain a visible character.' };
  const length = [...name].length;
  if (length > MAX_SPEAKER_NAME_LENGTH) {
    return { ok: false, reason: `The name must be at most ${MAX_SPEAKER_NAME_LENGTH} characters.` };
  }
  return { ok: true, name };
}
