/**
 * REST client for the speaker routes (ARCHITECTURE §17.5): list, rename, merge.
 * Same-origin fetch with a JSON content type, as the backend's Origin / content-type guard expects.
 */
import {
  type SessionId,
  type Speaker,
  type SpeakerId,
  type SpeakerMergeRequest,
  type SpeakerRenameRequest,
  type SpeakersChangedResponse,
  type SpeakersResponse,
} from '@p01/shared';
import { ApiClient, type FetchLike } from '../net/api';

export interface SpeakersApiOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  timeoutMs?: number;
}

export class SpeakersApi {
  private readonly client: ApiClient;

  /** Pass `client` to share the app's ApiClient (and so its default fetch); otherwise one is built from the options. */
  constructor(options: SpeakersApiOptions = {}, client?: ApiClient) {
    this.client = client ?? new ApiClient(options);
  }

  async list(id: SessionId, signal?: AbortSignal): Promise<Speaker[]> {
    const body = await this.client.json<SpeakersResponse>('GET', `/sessions/${encodeURIComponent(id)}/speakers`, signal);
    return body.speakers;
  }

  /** `displayName: null` resets to the automatic name. */
  rename(id: SessionId, speakerId: SpeakerId, displayName: string | null, signal?: AbortSignal): Promise<SpeakersChangedResponse> {
    const payload: SpeakerRenameRequest = { displayName };
    const path = `/sessions/${encodeURIComponent(id)}/speakers/${encodeURIComponent(speakerId)}`;
    return this.client.json<SpeakersChangedResponse>('PATCH', path, signal, payload);
  }

  /** Permanent: there is no un-merge. */
  merge(id: SessionId, from: SpeakerId[], into: SpeakerId, signal?: AbortSignal): Promise<SpeakersChangedResponse> {
    const payload: SpeakerMergeRequest = { from, into };
    return this.client.json<SpeakersChangedResponse>('POST', `/sessions/${encodeURIComponent(id)}/speakers/merge`, signal, payload);
  }
}
