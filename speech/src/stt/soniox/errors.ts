import type { ErrorInfo } from '@p01/shared';
import type { SonioxResponse } from './messages';

const MAX_MESSAGE_CHARS = 200;

/** Replace the API key (if it ever shows up in upstream text) and cap the length. */
export function sanitizeMessage(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (secret.length >= 4) out = out.split(secret).join('[redacted]');
  }
  out = out.replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  return out.length > MAX_MESSAGE_CHARS ? `${out.slice(0, MAX_MESSAGE_CHARS)}…` : out;
}

/**
 * Map a Soniox HTTP-style status (error JSON `error_code` or the HTTP upgrade status) to our ErrorInfo.
 * ARCHITECTURE §6.3: 401/403 -> STT_AUTH_FAILED; 402 -> STT_QUOTA_EXCEEDED; 429 -> STT_RATE_LIMITED
 * (retryable); 400 -> STT_BAD_REQUEST; 5xx / timeouts / max duration -> STT_STREAM_DROPPED (retryable).
 */
export function mapSonioxStatus(status: number | undefined, detail: string): ErrorInfo {
  const suffix = detail ? `: ${detail}` : '';
  switch (status) {
    case 401:
    case 403:
      return { code: 'STT_AUTH_FAILED', retryable: false, message: `Speech service rejected the API key (HTTP ${status})${suffix}` };
    case 402:
      return { code: 'STT_QUOTA_EXCEEDED', retryable: false, message: `Speech service balance or budget exhausted${suffix}` };
    case 429:
      return { code: 'STT_RATE_LIMITED', retryable: true, retryAfterMs: 2000, message: `Speech service rate limit reached${suffix}` };
    case 400:
      return { code: 'STT_BAD_REQUEST', retryable: false, message: `Speech service rejected the request${suffix}` };
    default:
      if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 413) {
        return { code: 'STT_BAD_REQUEST', retryable: false, message: `Speech service rejected the request (HTTP ${status})${suffix}` };
      }
      return { code: 'STT_STREAM_DROPPED', retryable: true, message: `Speech service stream ended with an error${status ? ` (code ${status})` : ''}${suffix}` };
  }
}

/** Map a Soniox error response JSON to ErrorInfo. */
export function mapSonioxErrorResponse(r: SonioxResponse, secrets: readonly string[]): ErrorInfo {
  const detail = sanitizeMessage([r.error_type, r.error_message].filter(Boolean).join(' - '), secrets);
  return mapSonioxStatus(r.error_code, detail);
}
