/**
 * REST client for the speaker routes (ARCHITECTURE §17.5): list, rename, merge.
 * Same-origin fetch with a JSON content type, as the backend's Origin / content-type guard expects.
 */
import {
  API_PREFIX,
  type ApiErrorResponse,
  type ErrorInfo,
  type SessionId,
  type Speaker,
  type SpeakerId,
  type SpeakerMergeRequest,
  type SpeakerRenameRequest,
  type SpeakersChangedResponse,
  type SpeakersResponse,
} from '@p01/shared';
import { ApiError, type FetchLike } from '../net/api';

export interface SpeakersApiOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

function isErrorInfo(value: unknown): value is ErrorInfo {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return typeof v.code === 'string' && typeof v.message === 'string' && typeof v.retryable === 'boolean';
}

export class SpeakersApi {
  private readonly baseUrl: string;
  private readonly fetchImpl: FetchLike;
  private readonly timeoutMs: number;

  constructor(options: SpeakersApiOptions = {}) {
    this.baseUrl = options.baseUrl ?? '';
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  async list(id: SessionId, signal?: AbortSignal): Promise<Speaker[]> {
    const body = await this.request<SpeakersResponse>('GET', `/sessions/${encodeURIComponent(id)}/speakers`, undefined, signal);
    return body.speakers;
  }

  /** `displayName: null` resets to the automatic name. */
  rename(id: SessionId, speakerId: SpeakerId, displayName: string | null, signal?: AbortSignal): Promise<SpeakersChangedResponse> {
    const payload: SpeakerRenameRequest = { displayName };
    return this.request<SpeakersChangedResponse>(
      'PATCH',
      `/sessions/${encodeURIComponent(id)}/speakers/${encodeURIComponent(speakerId)}`,
      payload,
      signal,
    );
  }

  /** Permanent: there is no un-merge. */
  merge(id: SessionId, from: SpeakerId[], into: SpeakerId, signal?: AbortSignal): Promise<SpeakersChangedResponse> {
    const payload: SpeakerMergeRequest = { from, into };
    return this.request<SpeakersChangedResponse>('POST', `/sessions/${encodeURIComponent(id)}/speakers/merge`, payload, signal);
  }

  private async request<T>(
    method: 'GET' | 'PATCH' | 'POST',
    path: string,
    payload: unknown,
    outer?: AbortSignal,
  ): Promise<T> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    const onOuterAbort = () => controller.abort();
    outer?.addEventListener('abort', onOuterAbort);
    try {
      const headers: Record<string, string> = { Accept: 'application/json' };
      if (payload !== undefined) headers['Content-Type'] = 'application/json';
      let response: Response;
      try {
        response = await this.fetchImpl(`${this.baseUrl}${API_PREFIX}${path}`, {
          method,
          headers,
          body: payload === undefined ? undefined : JSON.stringify(payload),
          signal: controller.signal,
        });
      } catch (cause) {
        if (outer?.aborted) throw cause;
        throw new ApiError(
          {
            code: 'CONNECTION_LOST',
            message: controller.signal.aborted ? 'The server did not answer in time.' : 'Cannot reach the server.',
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
