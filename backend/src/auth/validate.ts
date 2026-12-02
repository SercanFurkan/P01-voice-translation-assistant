import type { LoginRequest, SignupRequest } from '@p01/shared';

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_PASSWORD_LENGTH = 1024;
export const MAX_NAME_LENGTH = 100;
export const MAX_EMAIL_LENGTH = 254;

/** Pragmatic check (one @, no spaces, a dot in the domain). Deliverability is out of scope (no verification). */
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Trimmed and lower-cased: " Ana@Example.com " and "ana@example.com" are the same account. */
export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; message: string };

export function parseSignup(body: unknown): Parsed<SignupRequest> {
  if (!isRecord(body)) return { ok: false, message: 'Body must be a JSON object.' };
  const { name, email, password } = body;
  if (typeof name !== 'string' || name.trim() === '') return { ok: false, message: 'name is required.' };
  if (name.trim().length > MAX_NAME_LENGTH) return { ok: false, message: `name must be at most ${MAX_NAME_LENGTH} characters.` };
  if (typeof email !== 'string') return { ok: false, message: 'email must be a valid email address.' };
  const e = normalizeEmail(email);
  if (e.length > MAX_EMAIL_LENGTH || !EMAIL_RE.test(e)) return { ok: false, message: 'email must be a valid email address.' };
  if (typeof password !== 'string' || password.length < MIN_PASSWORD_LENGTH) {
    return { ok: false, message: `password must be at least ${MIN_PASSWORD_LENGTH} characters.` };
  }
  if (password.length > MAX_PASSWORD_LENGTH) return { ok: false, message: `password must be at most ${MAX_PASSWORD_LENGTH} characters.` };
  return { ok: true, value: { name: name.trim(), email: e, password } };
}

/** Login only checks the shape: anything else is answered with INVALID_CREDENTIALS by the service. */
export function parseLogin(body: unknown): Parsed<LoginRequest> {
  if (!isRecord(body)) return { ok: false, message: 'Body must be a JSON object.' };
  const { email, password } = body;
  if (typeof email !== 'string' || typeof password !== 'string') return { ok: false, message: 'email and password must be strings.' };
  if (password.length > MAX_PASSWORD_LENGTH || email.length > MAX_EMAIL_LENGTH * 2) {
    return { ok: false, message: 'email or password is too long.' };
  }
  return { ok: true, value: { email: normalizeEmail(email), password } };
}
