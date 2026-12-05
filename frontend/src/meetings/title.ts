import { MAX_SESSION_TITLE_LENGTH } from '@p01/shared';
import { codePointLength } from './format';

export type TitleCheck = { ok: true; value: string } | { ok: false; reason: 'empty' | 'too-long' | 'bad-chars' };

/**
 * Mirrors the server's title rule (ARCHITECTURE §20.10) so most mistakes are caught before a request:
 * control characters (line breaks included) are rejected, whitespace runs collapse to one space,
 * the result is trimmed and has 1–120 code points. The server stays the authority.
 */
export function checkTitle(raw: string): TitleCheck {
  const text = raw.normalize('NFC');
  if (/\p{Cc}/u.test(text)) return { ok: false, reason: 'bad-chars' };
  // Format characters (bidi controls, zero-width space...) except ZWNJ/ZWJ, which Persian and Indic scripts need.
  if (/[^\P{Cf}‌‍\u{e0020}-\u{e007f}]/u.test(text)) return { ok: false, reason: 'bad-chars' };
  const value = text.replace(/\s+/gu, ' ').trim();
  if (value.length === 0) return { ok: false, reason: 'empty' };
  if (codePointLength(value) > MAX_SESSION_TITLE_LENGTH) return { ok: false, reason: 'too-long' };
  return { ok: true, value };
}
