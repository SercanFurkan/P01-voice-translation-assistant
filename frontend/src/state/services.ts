/**
 * Everything the app needs from the outside world, as one injectable bundle (tests pass fakes).
 * `createDefaultServices()` wires the real browser APIs; it is only imported by main.tsx because
 * it pulls in the AudioWorklet bundle (`?worker&url`).
 */
import type { AudioSourceKind, ErrorInfo } from '@p01/shared';
import { detectBrowser, type BrowserSupport } from '../audio/browser';
import { AudioCapture, type CaptureStartOptions, type CaptureStartResult } from '../audio/capture';
import type { AudioContextLike } from '../audio/mixer';
import { workletUrl } from '../audio/worklet-url';
import { ApiClient } from '../net/api';
import { SessionClient, defaultWsUrl } from '../net/ws-client';

export interface AudioCaptureLike {
  start(options: CaptureStartOptions): Promise<CaptureStartResult>;
  stop(): void;
  setMicEnabled(enabled: boolean): void;
  reshareTab(): Promise<ErrorInfo | null>;
}

export interface CaptureHandlers {
  onFrame: (frame: ArrayBuffer) => void;
  onIssue: (error: ErrorInfo) => void;
}

export interface MeetingServices {
  api: Pick<ApiClient, 'getConfig' | 'getSession' | 'getSummary' | 'requestSummary'> &
    Partial<Pick<ApiClient, 'summaryMarkdownUrl'>>;
  browser: BrowserSupport;
  createClient(options: { resumeGraceMs?: number }): SessionClient;
  createCapture(handlers: CaptureHandlers): AudioCaptureLike;
}

export function createDefaultServices(): MeetingServices {
  const api = new ApiClient();
  return {
    api,
    browser: detectBrowser(),
    createClient: ({ resumeGraceMs }) => new SessionClient({ url: defaultWsUrl(), resumeGraceMs }),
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
