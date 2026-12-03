import type { ErrorCode, ErrorInfo } from '@p01/shared';

/** A failed export, already shaped for the job record (ARCHITECTURE §18.5). Messages never carry content or tokens. */
export class ExportError extends Error {
  constructor(
    readonly code: Extract<ErrorCode, 'EXPORT_FAILED' | 'INTEGRATION_AUTH_FAILED' | 'INTEGRATION_NOT_CONNECTED'>,
    message: string,
    readonly retryable: boolean,
    readonly httpStatus?: number,
  ) {
    super(message);
    this.name = 'ExportError';
  }

  toInfo(): ErrorInfo {
    return { code: this.code, message: this.message, retryable: this.retryable };
  }
}

export const authFailed = (): ExportError => new ExportError('INTEGRATION_AUTH_FAILED', 'The connection was rejected. Reconnect the integration.', false, 401);

/** A result link is only trusted when it parses as an https URL (it is shown to the user as a link). */
export function httpsUrlOrThrow(value: unknown): string {
  if (typeof value === 'string') {
    try {
      if (new URL(value).protocol === 'https:') return value;
    } catch {
      /* fall through */
    }
  }
  throw new ExportError('EXPORT_FAILED', 'The provider answered with an unexpected body.', true);
}
