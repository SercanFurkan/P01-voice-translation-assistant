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
  type LanguageCode,
  type NotesRequestAccepted,
  type NotesResponse,
  type SegmentsResponse,
  type TranscriptFormat,
} from '@p01/shared';
import { apiFetch } from './http';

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
    this.fetchImpl = options.fetchImpl ?? apiFetch;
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

  /** Notes state plus every ready final variant and the latest live draft. Always 200 for a known session. */
  getNotes(id: SessionId, signal?: AbortSignal): Promise<NotesResponse> {
    return this.json<NotesResponse>('GET', `/sessions/${encodeURIComponent(id)}/notes`, signal);
  }

  /** Final transcript rows of a finished or running session, in `index` order (with translations and speakers). */
  getSegments(id: SessionId, signal?: AbortSignal): Promise<SegmentsResponse> {
    return this.json<SegmentsResponse>('GET', `/sessions/${encodeURIComponent(id)}/segments`, signal);
  }

  /** (Re)generate the primary notes; the other languages are re-translated afterwards. Answers 202. */
  requestNotes(id: SessionId, signal?: AbortSignal): Promise<NotesRequestAccepted> {
    return this.json<NotesRequestAccepted>('POST', `/sessions/${encodeURIComponent(id)}/notes`, signal);
  }

  /** Adds (or retries) the notes translation into `language`. 200 when it already exists, 202 when started. */
  requestNotesLanguage(id: SessionId, language: LanguageCode, signal?: AbortSignal): Promise<NotesRequestAccepted> {
    return this.json<NotesRequestAccepted>(
      'POST',
      `/sessions/${encodeURIComponent(id)}/notes/${encodeURIComponent(language)}`,
      signal,
    );
  }

  transcriptUrl(id: SessionId, format: TranscriptFormat): string {
    return `${this.baseUrl}${API_PREFIX}/sessions/${encodeURIComponent(id)}/transcript?format=${format}`;
  }

  /** Markdown download of the notes: every ready language, or only `language`. */
  notesUrl(id: SessionId, language?: LanguageCode): string {
    const base = `${this.baseUrl}${API_PREFIX}/sessions/${encodeURIComponent(id)}/notes?format=md`;
    return language ? `${base}&lang=${encodeURIComponent(language)}` : base;
  }

  /** Shared JSON request path; `payload` (when given) is sent as a JSON body with a Content-Type. */
  async json<T>(
    method: 'GET' | 'POST' | 'PATCH',
    path: string,
    outer?: AbortSignal,
    payload?: unknown,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onOuterAbort = () => controller.abort();
    outer?.addEventListener('abort', onOuterAbort);
    try {
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${API_PREFIX}${path}`, {
          method,
          headers:
            payload === undefined
              ? { Accept: 'application/json' }
              : { Accept: 'application/json', 'Content-Type': 'application/json' },
          ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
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
