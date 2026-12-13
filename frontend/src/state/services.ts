/**
 * Everything the app needs from the outside world, as one injectable bundle (tests pass fakes).
 * `createDefaultServices()` wires the real browser APIs; it is only imported by main.tsx because
 * it pulls in the AudioWorklet bundle (`?worker&url`).
 */
import type { AudioSourceKind, ErrorInfo, ProtocolVersion } from '@p01/shared';
import { detectBrowser, type BrowserSupport } from '../audio/browser';
import { AudioCapture, type CaptureStartOptions, type CaptureStartResult } from '../audio/capture';
import type { AudioContextLike, FrameLevels } from '../audio/mixer';
import { workletUrl } from '../audio/worklet-url';
import { ApiClient } from '../net/api';
import { HttpMeetingsApi, type MeetingsApi } from '../meetings/meetings-api';
import { SpeakersApi } from '../speakers/speakers-api';
import { SessionClient, defaultWsUrl } from '../net/ws-client';

export interface AudioCaptureLike {
  start(options: CaptureStartOptions): Promise<CaptureStartResult>;
  stop(): void;
  setMicEnabled(enabled: boolean): void;
  reshareTab(): Promise<ErrorInfo | null>;
}

export interface CaptureHandlers {
  onFrame: (frame: ArrayBuffer, levels?: FrameLevels) => void;
  onIssue: (error: ErrorInfo) => void;
}

export interface MeetingServices {
  api: Pick<ApiClient, 'getConfig' | 'getSession' | 'getNotes' | 'getSegments' | 'requestNotes' | 'requestNotesLanguage'>;
  /** Speaker routes (rename, merge, list). */
  speakers: Pick<SpeakersApi, 'list' | 'rename' | 'merge'>;
  /** Past meetings, search, rename, delete and the account data routes. */
  meetings: MeetingsApi;
  browser: BrowserSupport;
  createClient(options: { resumeGraceMs?: number; protocolVersion?: ProtocolVersion }): SessionClient;
  createCapture(handlers: CaptureHandlers): AudioCaptureLike;
}

export function createDefaultServices(): MeetingServices {
  const api = new ApiClient();
  return {
    api,
    speakers: new SpeakersApi({}, api),
    meetings: new HttpMeetingsApi(),
    browser: detectBrowser(),
    createClient: ({ resumeGraceMs, protocolVersion }) =>
      new SessionClient({ url: defaultWsUrl(), resumeGraceMs, protocolVersion }),
    createCapture: (handlers) =>
      new AudioCapture({
        mediaDevices: (navigator.mediaDevices ?? {}) as MediaDevices,
        createContext: () => new AudioContext() as unknown as AudioContextLike,
        workletUrl,
        onFrame: handlers.onFrame,
        onIssue: handlers.onIssue,
      }),
  };
}

export type { AudioSourceKind };
