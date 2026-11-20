/**
 * Typed REST client for /api (see docs/ARCHITECTURE.md §6.2).
 * Downloads are plain links to the URLs the server hands out (`downloads.markdown` / `.text`),
 * so they need no code here except helpers to build fallback URLs.
 */
import {
  API_PREFIX,
  type ApiErrorResponse,
  type ConfigResponse,
  type ErrorInfo,
  type HealthResponse,
  type SessionId,
  type SessionInfoResponse,
  type SummaryRequestAccepted,
  type SummaryResponse,
  type TranscriptFormat,
} from '@p01/shared';

/** Error thrown for every failed REST call. `info` is always filled in. */
export class ApiError extends Error {
  readonly info: ErrorInfo;
  readonly status: number;

  constructor(info: ErrorInfo, status: number) {
    super(info.message);
    this.name = 'ApiError';
    this.info = info;
    this.status = status;
  }
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface ApiClientOptions {
  /** Prefix for all URLs, default "" (same origin). */
  baseUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

function isErrorInfo(value: unknown): value is ErrorInfo {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.code === 'string' && typeof v.message === 'string' && typeof v.retryable === 'boolean';
}

export class ApiClient {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: ApiClientOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  getHealth(signal?: AbortSignal): Promise<HealthResponse> {
    return this.json<HealthResponse>('GET', '/health', signal);
  }

  getConfig(signal?: AbortSignal): Promise<ConfigResponse> {
    return this.json<ConfigResponse>('GET', '/config', signal);
  }

  getSession(id: SessionId, signal?: AbortSignal): Promise<SessionInfoResponse> {
    return this.json<SessionInfoResponse>('GET', `/sessions/${encodeURIComponent(id)}`, signal);
  }

  /** 200 -> ready | failed, 202 -> not_started | pending. */
  getSummary(id: SessionId, signal?: AbortSignal): Promise<SummaryResponse> {
    return this.json<SummaryResponse>('GET', `/sessions/${encodeURIComponent(id)}/summary`, signal);
  }

  /** (Re)generate the summary. The result arrives via WS or via getSummary(). */
  requestSummary(id: SessionId, signal?: AbortSignal): Promise<SummaryRequestAccepted> {
    return this.json<SummaryRequestAccepted>(
      'POST',
      `/sessions/${encodeURIComponent(id)}/summary`,
      signal,
    );
  }

  transcriptUrl(id: SessionId, format: TranscriptFormat): string {
    return `${this.baseUrl}${API_PREFIX}/sessions/${encodeURIComponent(id)}/transcript?format=${format}`;
  }

  summaryMarkdownUrl(id: SessionId): string {
    return `${this.baseUrl}${API_PREFIX}/sessions/${encodeURIComponent(id)}/summary?format=md`;
  }

  private async json<T>(method: 'GET' | 'POST', path: string, outer?: AbortSignal): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onOuterAbort = () => controller.abort();
    outer?.addEventListener('abort', onOuterAbort);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${API_PREFIX}${path}`, {
          method,
          headers: { Accept: 'application/json' },
          signal: controller.signal,
        });
      } catch (cause) {
        if (outer?.aborted) throw cause;
        const timedOut = controller.signal.aborted;
        throw new ApiError(
          {
            code: 'CONNECTION_LOST',
            message: timedOut ? 'The server did not answer in time.' : 'Cannot reach the server.',
            retryable: true,
          },
          0,
        );
      }

      let body: unknown = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }

      if (!response.ok) {
        const fromServer = (body as Partial<ApiErrorResponse> | null)?.error;
        throw new ApiError(
          isErrorInfo(fromServer)
            ? fromServer
            : {
                code: response.status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR',
                message: `Server answered ${response.status}.`,
                retryable: response.status >= 500,
              },
          response.status,
        );
      }
      if (body === null) {
        throw new ApiError(
          { code: 'INTERNAL_ERROR', message: 'Server sent an unreadable answer.', retryable: true },
          response.status,
        );
      }
      return body as T;
    } finally {
      clearTimeout(timer);
      outer?.removeEventListener('abort', onOuterAbort);
    }
  }
}
