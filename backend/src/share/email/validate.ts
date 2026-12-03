import { LANGUAGE_CODES, type EmailShareRequest, type LanguageCode } from '@p01/shared';

export const MAX_RECIPIENTS = 20;
export const MAX_MESSAGE_CHARS = 1000;
export const MAX_SUBJECT_CHARS = 200;
/** Raw array length above which the request is refused before any per-entry work. */
const MAX_RAW_RECIPIENTS = 100;

const LOCAL = /^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
/** CR, LF, any other control character and the Unicode line/paragraph separators. */
const CONTROL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]');

/** A plain `local@domain` addr-spec (RFC 5322 subset: no display name, quotes, comments or IDN). */
export function isValidAddress(address: string): boolean {
  if (address.length > 254) return false;
  const at = address.lastIndexOf('@');
  if (at < 1 || at !== address.indexOf('@')) return false;
  const local = address.slice(0, at);
  const domain = address.slice(at + 1);
  if (local.length > 64 || !LOCAL.test(local) || local.startsWith('.') || local.endsWith('.') || local.includes('..')) return false;
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every((l) => LABEL.test(l)) && !/^\d+$/.test(labels[labels.length - 1]!);
}

export type EmailParse = { ok: true; value: EmailShareRequest } | { ok: false; message: string };

/**
 * Syntax checks of POST /api/sessions/:id/email (ARCHITECTURE §19.3). Recipients are trimmed, lower-cased and
 * de-duplicated (first occurrence order). `lang` is checked against the session by the caller.
 */
export function parseEmailRequest(raw: unknown): EmailParse {
  const fail = (message: string): EmailParse => ({ ok: false, message });
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return fail('The body must be a JSON object.');
  const b = raw as Record<string, unknown>;

  if (!Array.isArray(b.to) || b.to.length === 0) return fail('to must be a non-empty list of email addresses.');
  if (b.to.length > MAX_RAW_RECIPIENTS) return fail(`At most ${MAX_RECIPIENTS} recipients are allowed.`);
  const to: string[] = [];
  for (const item of b.to) {
    if (typeof item !== 'string') return fail('Every recipient must be a string.');
    const address = item.trim().toLowerCase();
    if (!isValidAddress(address)) return fail('A recipient is not a valid email address.');
    if (!to.includes(address)) to.push(address);
  }
  if (to.length > MAX_RECIPIENTS) return fail(`At most ${MAX_RECIPIENTS} recipients are allowed.`);

  if (typeof b.lang !== 'string' || !(LANGUAGE_CODES as readonly string[]).includes(b.lang)) return fail('lang must be a language code.');

  const items = b.include;
  const includeOk =
    Array.isArray(items) &&
    items.length > 0 &&
    items.every((i) => i === 'notes' || i === 'transcript') &&
    new Set(items).size === items.length;
  if (!includeOk) return fail('include must be a non-empty list of "notes" and "transcript" without duplicates.');

  const text = (name: 'message' | 'subject', max: number): string | undefined | null => {
    const v = b[name];
    if (v === undefined) return undefined;
    if (typeof v !== 'string' || v.length > max || CONTROL.test(v)) return null;
    return v;
  };
  const message = text('message', MAX_MESSAGE_CHARS);
  if (message === null) return fail(`message must be one line of at most ${MAX_MESSAGE_CHARS} characters without control characters.`);
  const subject = text('subject', MAX_SUBJECT_CHARS);
  if (subject === null) return fail(`subject must be one line of at most ${MAX_SUBJECT_CHARS} characters without control characters.`);
  if (b.attachPdf !== undefined && typeof b.attachPdf !== 'boolean') return fail('attachPdf must be true or false.');

  return {
    ok: true,
    value: {
      to,
      lang: b.lang as LanguageCode,
      include: (items as ('notes' | 'transcript')[]).slice().sort() as ('notes' | 'transcript')[],
      ...(message !== undefined && message.trim() !== '' ? { message: message.trim() } : {}),
      ...(subject !== undefined && subject.trim() !== '' ? { subject: subject.trim() } : {}),
      ...(b.attachPdf === true ? { attachPdf: true } : {}),
    },
  };
}
