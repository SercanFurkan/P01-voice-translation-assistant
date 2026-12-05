/**
 * REST client for past meetings, search, rename, delete and the account data routes
 * (docs/ARCHITECTURE.md §20.10 to §20.12). Same-origin fetch through `apiFetch`, so any 401 logs
 * the user out in one place. Query text and transcript snippets are never logged here.
 */
import {
  API_PREFIX,
  type AccountDeleteRequest,
  type ApiErrorResponse,
  type ErrorInfo,
  type LanguageCode,
  type SearchResponse,
  type SessionId,
  type SessionListResponse,
  type SessionTitleRequest,
  type SessionTitleResponse,
} from '@p01/shared';
import { ApiError, type FetchLike } from '../net/api';
import { apiFetch, retryAfterSec } from '../net/http';

export interface ListParams {
  cursor?: string | null;
  limit?: number;
  /** YYYY-MM-DD, inclusive. */
  from?: string;
  /** YYYY-MM-DD, inclusive for the user (the server treats a date-only `to` as the end of that day). */
  to?: string;
  language?: LanguageCode;
}

export interface SearchParams {
  q: string;
  cursor?: string | null;
  limit?: number;
}

export interface AccountExportDownload {
  blob: Blob;
  filename: string;
}

/** What the screens need from the backend. Tests and demo mode provide fakes. */
export interface MeetingsApi {
  list(params: ListParams, signal?: AbortSignal): Promise<SessionListResponse>;
  search(params: SearchParams, signal?: AbortSignal): Promise<SearchResponse>;
  /** `title: null` removes the user title. */
  rename(id: SessionId, title: string | null, signal?: AbortSignal): Promise<SessionTitleResponse>;
  remove(id: SessionId, signal?: AbortSignal): Promise<void>;
  deleteAccount(password: string, signal?: AbortSignal): Promise<void>;
  exportAccount(signal?: AbortSignal): Promise<AccountExportDownload>;
}

/** An ApiError that also carries the Retry-After seconds of a 429. */
export class MeetingsApiError extends ApiError {
  readonly retryAfterSec?: number;

  constructor(info: ErrorInfo, status: number, retryAfter?: number) {
    super(info, status);
    this.name = 'MeetingsApiError';
    this.retryAfterSec = retryAfter;
  }
}

export interface MeetingsApiOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

function isErrorInfo(value: unknown): value is ErrorInfo {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.code === 'string' && typeof v.message === 'string' && typeof v.retryable === 'boolean';
}

export class HttpMeetingsApi implements MeetingsApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: MeetingsApiOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.fetchImpl = options.fetchImpl ?? apiFetch;
    this.timeoutMs = options.timeoutMs ?? 15_000;
  }

  list(params: ListParams, signal?: AbortSignal): Promise<SessionListResponse> {
    const query = new URLSearchParams();
    if (params.cursor) query.set('cursor', params.cursor);
    if (params.limit) query.set('limit', String(params.limit));
    if (params.from) query.set('from', params.from);
    if (params.to) query.set('to', params.to);
    if (params.language) query.set('language', params.language);
    return this.request<SessionListResponse>('GET', `/sessions${suffix(query)}`, { signal });
  }

  search(params: SearchParams, signal?: AbortSignal): Promise<SearchResponse> {
    const query = new URLSearchParams({ q: params.q });
    if (params.cursor) query.set('cursor', params.cursor);
    if (params.limit) query.set('limit', String(params.limit));
    return this.request<SearchResponse>('GET', `/sessions/search${suffix(query)}`, { signal });
  }

  rename(id: SessionId, title: string | null, signal?: AbortSignal): Promise<SessionTitleResponse> {
    const body: SessionTitleRequest = { title };
    return this.request<SessionTitleResponse>('PATCH', `/sessions/${encodeURIComponent(id)}`, { signal, body });
  }

  async remove(id: SessionId, signal?: AbortSignal): Promise<void> {
    await this.request<null>('DELETE', `/sessions/${encodeURIComponent(id)}`, { signal, empty: true });
  }

  async deleteAccount(password: string, signal?: AbortSignal): Promise<void> {
    const body: AccountDeleteRequest = { password };
    await this.request<null>('DELETE', '/account', { signal, body, empty: true });
  }

  async exportAccount(signal?: AbortSignal): Promise<AccountExportDownload> {
    const response = await this.send('GET', '/account/export', { signal, accept: '*/*' });
    if (!response.ok) throw await this.failure(response);
    const blob = await response.blob();
    const named = /filename="([^"]+)"/.exec(response.headers.get('content-disposition') ?? '')?.[1];
    const filename = named && /^[\w.-]+$/.test(named) ? named : `minuvo-export-${new Date().toISOString().slice(0, 10)}.json`;
    return { blob, filename };
  }

  private async send(
    method: string,
    path: string,
    opts: { signal?: AbortSignal; body?: unknown; accept?: string },
  ): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onOuterAbort = () => controller.abort();
    opts.signal?.addEventListener('abort', onOuterAbort);
    try {
      return await this.fetchImpl(`${this.baseUrl}${API_PREFIX}${path}`, {
        method,
        credentials: 'include',
        headers: {
          Accept: opts.accept ?? 'application/json',
          ...(opts.body === undefined ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(opts.body === undefined ? {} : { body: JSON.stringify(opts.body) }),
        signal: controller.signal,
      });
    } catch (cause) {
      if (opts.signal?.aborted) throw cause;
      throw new MeetingsApiError(
        {
          code: 'CONNECTION_LOST',
          message: controller.signal.aborted ? 'The server did not answer in time.' : 'Cannot reach the server.',
          retryable: true,
        },
        0,
      );
    } finally {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onOuterAbort);
    }
  }

  private async request<T>(
    method: string,
    path: string,
    opts: { signal?: AbortSignal; body?: unknown; empty?: boolean },
  ): Promise<T> {
    const response = await this.send(method, path, opts);
    if (!response.ok) throw await this.failure(response);
    if (opts.empty) return null as T;
    try {
      return (await response.json()) as T;
    } catch {
      throw new MeetingsApiError(
        { code: 'INTERNAL_ERROR', message: 'Server sent an unreadable answer.', retryable: true },
        response.status,
      );
    }
  }

  private async failure(response: Response): Promise<MeetingsApiError> {
    let fromServer: unknown;
    try {
      fromServer = ((await response.json()) as Partial<ApiErrorResponse> | null)?.error;
    } catch {
      fromServer = undefined;
    }
    const info: ErrorInfo = isErrorInfo(fromServer)
      ? fromServer
      : {
          code: response.status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR',
          message: `Server answered ${response.status}.`,
          retryable: response.status >= 500,
        };
    return new MeetingsApiError(info, response.status, retryAfterSec(response));
  }
}

function suffix(query: URLSearchParams): string {
  const text = query.toString();
  return text ? `?${text}` : '';
}

/** True for an error that means "storage is not in database mode" (503 from ARCHITECTURE §20.10). */
export function isStorageUnavailable(error: unknown): boolean {
  return error instanceof ApiError && error.status === 503;
}
