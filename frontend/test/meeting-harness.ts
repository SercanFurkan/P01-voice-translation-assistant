import { vi } from 'vitest';
import type { BrowserSupport } from '../src/audio/browser';
import { SessionClient } from '../src/net/ws-client';
import type { AudioCaptureLike, CaptureHandlers, MeetingServices } from '../src/state/services';
import { MockMeetingsApi } from '../src/meetings/mock-meetings';
import { FakeWebSocket } from './fake-websocket';
import { bothInfo, configResponse, pendingInfo } from './fixtures';

export const chromium: BrowserSupport = { chromium: true, canCaptureMic: true, canCaptureTab: true, secureContext: true };

export interface Harness {
  services: MeetingServices;
  capture: {
    start: ReturnType<typeof vi.fn>;
    stop: ReturnType<typeof vi.fn>;
    setMicEnabled: ReturnType<typeof vi.fn>;
    reshareTab: ReturnType<typeof vi.fn>;
  };
  handlers: () => CaptureHandlers;
  api: {
    getConfig: ReturnType<typeof vi.fn>;
    getSession: ReturnType<typeof vi.fn>;
    getNotes: ReturnType<typeof vi.fn>;
    getSegments: ReturnType<typeof vi.fn>;
    requestNotes: ReturnType<typeof vi.fn>;
    requestNotesLanguage: ReturnType<typeof vi.fn>;
  };
  speakersApi: {
    list: ReturnType<typeof vi.fn>;
    rename: ReturnType<typeof vi.fn>;
    merge: ReturnType<typeof vi.fn>;
  };
}

/** Fake MeetingServices: real SessionClient over FakeWebSocket, mock capture and REST. */
export function harness(over: { browser?: BrowserSupport; captureStart?: () => Promise<unknown> } = {}): Harness {
  let handlers: CaptureHandlers | null = null;
  const capture = {
    start: vi.fn(over.captureStart ?? (async () => ({ active: { mic: true, tab: false }, issues: [] }))),
    stop: vi.fn(),
    setMicEnabled: vi.fn(),
    reshareTab: vi.fn(async () => null),
  };
  const api = {
    getConfig: vi.fn(async () => configResponse),
    getSession: vi.fn(async () => {
      throw new Error('offline');
    }),
    getNotes: vi.fn(async () => {
      throw new Error('offline');
    }),
    getSegments: vi.fn(async () => {
      throw new Error('offline');
    }),
    requestNotes: vi.fn(async () => ({ notes: pendingInfo })),
    requestNotesLanguage: vi.fn(async () => ({ notes: bothInfo })),
  };
  const speakersApi = {
    list: vi.fn(async () => []),
    rename: vi.fn(async () => ({ speakers: [], notesStale: false })),
    merge: vi.fn(async () => ({ speakers: [], notesStale: false })),
  };
  const services: MeetingServices = {
    api: api as unknown as MeetingServices['api'],
    speakers: speakersApi as unknown as MeetingServices['speakers'],
    meetings: new MockMeetingsApi({ meetings: [] }),
    browser: over.browser ?? chromium,
    createClient: ({ resumeGraceMs, protocolVersion }) =>
      new SessionClient({
        url: 'ws://test/ws',
        createSocket: (u) => new FakeWebSocket(u),
        resumeGraceMs,
        protocolVersion,
      }),
    createCapture: (h) => {
      handlers = h;
      return capture as unknown as AudioCaptureLike;
    },
  };
  return { services, capture, api, speakersApi, handlers: () => handlers as CaptureHandlers };
}

export const fakeServices = (): MeetingServices => harness().services;
