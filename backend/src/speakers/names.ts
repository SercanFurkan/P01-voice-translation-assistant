import { MAX_SPEAKER_NAME_LENGTH } from '@p01/shared';

export type NameCheck = { ok: true; name: string } | { ok: false; reason: string };

/** U+202A-U+202E (embeddings, overrides) and U+2066-U+2069 (isolates): they can reorder text in an export. */
const BIDI_CONTROL_RE = /[‪-‮⁦-⁩]/u;
/** Control characters other than the whitespace ones, which are collapsed before this check. */
const CONTROL_RE = /\p{Cc}/u;

/**
 * Normalize and validate a speaker display name (ARCHITECTURE §15.5):
 * NFC, trim, runs of whitespace (spaces, tabs, line breaks, NBSP...) collapse to one space, then control
 * characters and bidi controls are rejected, length 1-60 code points.
 * So "Ayse\nYilmaz" becomes "Ayse Yilmaz" (always single-line), while "Ay\u0000se" is rejected.
 */
export function normalizeSpeakerName(input: unknown): NameCheck {
  if (typeof input !== 'string') return { ok: false, reason: 'The name must be a string.' };
  const name = input.normalize('NFC').replace(/\s+/gu, ' ').trim();
  if (CONTROL_RE.test(name)) return { ok: false, reason: 'The name must not contain control characters.' };
  if (BIDI_CONTROL_RE.test(name)) return { ok: false, reason: 'The name must not contain text direction controls.' };
  const length = [...name].length;
  if (length < 1) return { ok: false, reason: 'The name must not be empty.' };
  if (length > MAX_SPEAKER_NAME_LENGTH) {
    return { ok: false, reason: `The name must be at most ${MAX_SPEAKER_NAME_LENGTH} characters.` };
  }
  return { ok: true, name };
}
