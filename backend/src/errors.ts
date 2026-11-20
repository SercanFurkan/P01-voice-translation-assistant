import { ERROR_CODES, type ErrorCode, type ErrorInfo } from '@p01/shared';

const CODE_SET: ReadonlySet<string> = new Set<string>(ERROR_CODES);

/** Backend-originated error carrying the contract's ErrorInfo shape. */
export class AppError extends Error implements ErrorInfo {
  readonly code: ErrorCode;
  readonly retryable: boolean;
  readonly retryAfterMs?: number;

  constructor(code: ErrorCode, message: string, retryable = false, retryAfterMs?: number) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    this.retryable = retryable;
    if (retryAfterMs !== undefined) this.retryAfterMs = retryAfterMs;
  }
}

export function errorInfo(code: ErrorCode, message: string, retryable = false, retryAfterMs?: number): ErrorInfo {
  const info: ErrorInfo = { code, message, retryable };
  if (retryAfterMs !== undefined) info.retryAfterMs = retryAfterMs;
  return info;
}

/** Does `e` carry a valid ErrorInfo shape (ProviderError from the speech package, AppError, plain info)? */
export function hasErrorInfoShape(e: unknown): e is ErrorInfo {
  if (typeof e !== 'object' || e === null) return false;
  const c = e as Partial<ErrorInfo>;
  return typeof c.code === 'string' && CODE_SET.has(c.code) && typeof c.message === 'string' && typeof c.retryable === 'boolean';
}

/**
 * Convert anything thrown into a client-safe ErrorInfo. Provider errors are promised secret-free by the
 * contract; unknown errors are replaced by a generic message (details go to the server log only).
 */
export function toErrorInfo(
  e: unknown,
  fallbackCode: ErrorCode = 'INTERNAL_ERROR',
  fallbackMessage = 'Internal server error.',
): ErrorInfo {
  if (hasErrorInfoShape(e)) return errorInfo(e.code, e.message, e.retryable, e.retryAfterMs);
  return errorInfo(fallbackCode, fallbackMessage, fallbackCode !== 'INTERNAL_ERROR');
}
