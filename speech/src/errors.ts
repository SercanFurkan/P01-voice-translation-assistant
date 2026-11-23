import { ERROR_CODES } from '@p01/shared';
import type { ErrorCode, ErrorInfo, ProviderError } from '@p01/shared';

/** Error codes for which retrying the same operation later may succeed. */
const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'STT_UNAVAILABLE',
  'STT_RATE_LIMITED',
  'STT_STREAM_DROPPED',
  'TRANSLATION_FAILED',
  'TRANSLATION_TIMEOUT',
  'TRANSLATION_RATE_LIMITED',
  'NOTES_FAILED',
  'NOTES_TIMEOUT',
  'NOTES_TRANSLATION_FAILED',
  'STORAGE_FAILED',
]);

/** Default `retryable` flag for an error code. */
export function isRetryableCode(code: ErrorCode): boolean {
  return RETRYABLE_CODES.has(code);
}

export interface SpeechErrorOptions {
  retryable?: boolean;
  retryAfterMs?: number;
  cause?: unknown;
}

/**
 * Error thrown/emitted by every speech service. Satisfies `ProviderError`
 * (an Error with the `ErrorInfo` shape). Messages must never contain secrets.
 */
export class SpeechError extends Error implements ProviderError {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(code: ErrorCode, message: string, options: SpeechErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'SpeechError';
    this.code = code;
    this.retryable = options.retryable ?? isRetryableCode(code);
    if (options.retryAfterMs !== undefined) this.retryAfterMs = options.retryAfterMs;
  }

  /** Plain serializable form (no stack, no cause). */
  toInfo(): ErrorInfo {
    return toErrorInfo(this);
  }
}

const ERROR_CODE_SET: ReadonlySet<string> = new Set<string>(ERROR_CODES);

/** Type guard for `ProviderError` (Error + valid code + boolean retryable). */
export function isProviderError(e: unknown): e is ProviderError {
  if (!(e instanceof Error)) return false;
  const candidate = e as Error & Partial<ErrorInfo>;
  return (
    typeof candidate.code === 'string' &&
    ERROR_CODE_SET.has(candidate.code) &&
    typeof candidate.retryable === 'boolean'
  );
}

/** Strip a ProviderError (or ErrorInfo) down to the plain `ErrorInfo` fields. */
export function toErrorInfo(e: ErrorInfo): ErrorInfo {
  const info: ErrorInfo = { code: e.code, message: e.message, retryable: e.retryable };
  if (e.retryAfterMs !== undefined) info.retryAfterMs = e.retryAfterMs;
  return info;
}
