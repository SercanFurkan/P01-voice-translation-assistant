/**
 * Claims an extension pairing (docs/ARCHITECTURE.md §14.5): the extension shows a code and a link
 * with `?id=<pairingId>`; the logged-in user submits both here. The code is only ever put in the
 * request body, never stored or logged.
 */
import { API_PREFIX, type ExtensionPairClaimRequest } from '@p01/shared';
import { apiFetch } from './http';

export const PAIRING_CODE_LENGTH = 6;
/** Same alphabet as backend/src/auth/tokens.ts (no 0/O, 1/I/L). */
export const PAIRING_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** The backend deletes a pairing on the 5th wrong code. */
export const PAIRING_MAX_FAILED_ATTEMPTS = 5;

/** Uppercases and drops everything but letters and digits ("abc-123" becomes "ABC123"), at most 6 characters. */
export function normalizeCodeInput(raw: string): string {
  return raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, PAIRING_CODE_LENGTH);
}

export function hasOnlyCodeCharacters(code: string): boolean {
  return [...code].every((ch) => PAIRING_ALPHABET.includes(ch));
}

export type ClaimResult =
  | { ok: true }
  /** 400 INVALID_CREDENTIALS */
  | { ok: false; reason: 'wrong-code' }
  /** 404 NOT_FOUND: unknown, expired or locked (the backend does not tell these apart) */
  | { ok: false; reason: 'not-found' }
  /** 409 INVALID_STATE */
  | { ok: false; reason: 'already-used' }
  /** 429 RATE_LIMITED */
  | { ok: false; reason: 'rate-limited'; retryAfterSec?: number }
  /** 401: the session ended (the shared fetch layer also sends the user to /login) */
  | { ok: false; reason: 'unauthenticated' }
  /** 400 INVALID_MESSAGE, 403 */
  | { ok: false; reason: 'invalid' }
  | { ok: false; reason: 'network' }
  | { ok: false; reason: 'failed' };

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface PairingApi {
  claim(pairingId: string, code: string): Promise<ClaimResult>;
}

export function createPairingApi(fetchImpl: FetchLike = apiFetch, baseUrl = ''): PairingApi {
  return {
    async claim(pairingId, code) {
      const body: ExtensionPairClaimRequest = { pairingId, code };
      let response: Response;
      try {
        response = await fetchImpl(`${baseUrl}${API_PREFIX}/extension/pair/claim`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
      } catch {
        return { ok: false, reason: 'network' };
      }
      if (response.ok) return { ok: true };
      let serverCode: string | undefined;
      try {
        const data = (await response.json()) as { error?: { code?: unknown } };
        if (typeof data.error?.code === 'string') serverCode = data.error.code;
      } catch {
        /* no JSON body */
      }
      switch (response.status) {
        case 400:
          return serverCode === 'INVALID_CREDENTIALS' ? { ok: false, reason: 'wrong-code' } : { ok: false, reason: 'invalid' };
        case 401:
          return { ok: false, reason: 'unauthenticated' };
        case 403:
          return { ok: false, reason: 'invalid' };
        case 404:
          return { ok: false, reason: 'not-found' };
        case 409:
          return { ok: false, reason: 'already-used' };
        case 429: {
          const wait = Number(response.headers.get('retry-after'));
          return { ok: false, reason: 'rate-limited', retryAfterSec: Number.isFinite(wait) && wait > 0 ? wait : undefined };
        }
        default:
          return { ok: false, reason: response.status >= 500 ? 'failed' : 'invalid' };
      }
    },
  };
}
