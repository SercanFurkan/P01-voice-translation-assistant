import { MAX_SESSION_TITLE_LENGTH } from '@p01/shared';
import { normalizeLine } from './line-text';

export type TitleResult = { ok: true; title: string | null } | { ok: false; message: string };

/**
 * Validate and normalise a user-set meeting title (ARCHITECTURE §20.10).
 * `null` clears the title. A string is NFC-normalised, whitespace runs collapse to one space, the result is
 * trimmed; control and bidi characters and lengths outside 1..120 code points are rejected.
 * Messages never echo the value.
 */
export function normalizeTitle(value: unknown): TitleResult {
  if (value === null) return { ok: true, title: null };
  if (typeof value !== 'string') return { ok: false, message: 'title must be a string or null.' };
  const line = normalizeLine(value, 'title', 1, MAX_SESSION_TITLE_LENGTH);
  return line.ok ? { ok: true, title: line.value } : line;
}
