import Anthropic from '@anthropic-ai/sdk';
import type { ErrorCode } from '@p01/shared';
import { SpeechError } from './errors';
import { sanitizeMessage } from './stt/soniox/errors';

export type LlmUse = 'translation' | 'notes' | 'notes_translation';

export interface LlmErrorContext {
  use: LlmUse;
  /** True if OUR per-attempt timer fired. */
  timedOut: boolean;
  timeoutMs: number;
  /** The caller's abort signal (to tell a caller abort from a timeout). */
  callerSignal?: AbortSignal | undefined;
  /** Values (API key) to scrub from upstream text. */
  secrets: readonly string[];
}

const CODES: Record<LlmUse, { failed: ErrorCode; timeout: ErrorCode; rateLimited: ErrorCode; label: string }> = {
  translation: {
    failed: 'TRANSLATION_FAILED',
    timeout: 'TRANSLATION_TIMEOUT',
    rateLimited: 'TRANSLATION_RATE_LIMITED',
    label: 'Translation',
  },
  // There is no NOTES_RATE_LIMITED code: a rate-limited notes call is a retryable NOTES_FAILED.
  // Live notes share the 'notes' codes.
  notes: { failed: 'NOTES_FAILED', timeout: 'NOTES_TIMEOUT', rateLimited: 'NOTES_FAILED', label: 'Notes' },
  notes_translation: {
    failed: 'NOTES_TRANSLATION_FAILED',
    timeout: 'NOTES_TIMEOUT',
    rateLimited: 'NOTES_TRANSLATION_FAILED',
    label: 'Notes translation',
  },
};

export function abortedError(use: LlmUse): SpeechError {
  return new SpeechError(CODES[use].failed, `${CODES[use].label} aborted`, { retryable: false });
}

/** `retry-after-ms` (ms) or `retry-after` (seconds); undefined if absent/invalid. */
export function retryAfterFromHeaders(headers: Headers | undefined): number | undefined {
  if (!headers) return undefined;
  const msRaw = headers.get('retry-after-ms');
  const ms = Number(msRaw);
  if (msRaw && Number.isFinite(ms) && ms >= 0) return Math.round(ms);
  const sRaw = headers.get('retry-after');
  const s = Number(sRaw);
  if (sRaw && Number.isFinite(s) && s >= 0) return Math.round(s * 1000);
  return undefined;
}

/**
 * Map an SDK / network error to a ProviderError (ARCHITECTURE §6.3), using the SDK's typed error classes.
 * 401/403/402 -> LLM_AUTH_FAILED; 429/529 -> rate-limited (retryable); timeout -> *_TIMEOUT;
 * connection / 5xx -> *_FAILED (retryable); other 4xx -> *_FAILED (not retryable).
 */
export function mapAnthropicError(e: unknown, ctx: LlmErrorContext): SpeechError {
  const codes = CODES[ctx.use];
  if (ctx.callerSignal?.aborted && !ctx.timedOut) return abortedError(ctx.use);
  if (ctx.timedOut) {
    return new SpeechError(codes.timeout, `${codes.label} timed out after ${ctx.timeoutMs} ms`, { retryable: true, cause: e });
  }
  const detail = (): string => sanitizeMessage(e instanceof Error ? e.message : String(e), ctx.secrets);

  if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
    return new SpeechError('LLM_AUTH_FAILED', `Claude API rejected the API key (HTTP ${e.status}). Check ANTHROPIC_API_KEY`, {
      retryable: false,
      cause: e,
    });
  }
  if (e instanceof Anthropic.PaymentRequiredError) {
    return new SpeechError('LLM_AUTH_FAILED', 'Claude API reports a billing problem (HTTP 402). Check the account balance', {
      retryable: false,
      cause: e,
    });
  }
  if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.OverloadedError) {
    const retryAfterMs = retryAfterFromHeaders(e.headers);
    return new SpeechError(codes.rateLimited, `Claude API is rate limited or overloaded (HTTP ${e.status})`, {
      retryable: true,
      ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
      cause: e,
    });
  }
  if (e instanceof Anthropic.APIUserAbortError) return abortedError(ctx.use);
  if (e instanceof Anthropic.APIConnectionTimeoutError) {
    return new SpeechError(codes.timeout, 'Claude API connection timed out', { retryable: true, cause: e });
  }
  if (e instanceof Anthropic.APIConnectionError) {
    return new SpeechError(codes.failed, `Cannot reach the Claude API: ${detail()}`, { retryable: true, cause: e });
  }
  if (e instanceof Anthropic.APIError) {
    const status = e.status;
    const retryable = status === undefined || status >= 500 || status === 408 || status === 409;
    return new SpeechError(codes.failed, `Claude API error (HTTP ${status ?? '?'}): ${detail()}`, { retryable, cause: e });
  }
  return new SpeechError(codes.failed, `${codes.label} failed: ${detail()}`, { retryable: false, cause: e });
}
