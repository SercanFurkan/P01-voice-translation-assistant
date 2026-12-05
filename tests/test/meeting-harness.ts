import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp, type AppHandle, type CreateAppOptions } from '@p01/backend';
import {
  AUDIO_FORMAT,
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_DURATION_MS,
  PROTOCOL_VERSION,
  WS_PATH,
  type ClientMessage,
  type MockFaults,
  type LanguageCode,
  type ServerMessage,
  type ServerMessageV3,
  type SessionStartedMessage,
  type SpeechServices,
} from '@p01/shared';
import { afterEach, expect } from 'vitest';
import { WebSocket } from 'ws';

const ORIGIN = 'http://127.0.0.1:5173';
const SILENCE_FRAME = Buffer.alloc(AUDIO_FRAME_BYTES);
const WAIT_MS = 3000;

type Message<T extends ServerMessageV3['type']> = Extract<ServerMessageV3, { type: T }>;

const clients = new Set<WebSocket>();
const apps = new Set<AppHandle>();
const dataDirs = new Set<string>();

afterEach(async () => {
  try {
    await Promise.all([...clients].map(async (socket) => {
      if (socket.readyState === WebSocket.CLOSED) return;
      const closed = once(socket, 'close');
      socket.terminate();
      await closed;
    }));
  } finally {
    try {
      await Promise.all([...apps].map((app) => app.close()));
    } finally {
      await Promise.all([...dataDirs].map((dir) => rm(dir, { recursive: true, force: true })));
      dataDirs.clear();
      apps.clear();
      clients.clear();
    }
  }
});

/** Live notes tuned for tests: first run ~1 s after start, one new final is enough. */
export const FAST_LIVE_NOTES = { LIVE_NOTES_INTERVAL_MS: '1000', LIVE_NOTES_MIN_NEW_SEGMENTS: '1' } as const;

export async function boot({ faults, graceMs, dataDir, env, services, logger, meetingsClock }: {
  faults?: MockFaults;
  graceMs?: number;
  dataDir?: string;
  /** Extra env vars (e.g. LIVE_NOTES_INTERVAL_MS). Never put secrets here. */
  env?: Record<string, string>;
  /** Replace the speech services (e.g. counting wrappers around the mocks). */
  services?: SpeechServices;
  /** Replace the logger (log capture tests). */
  logger?: CreateAppOptions['logger'];
  /** Test clock of the retention job. */
  meetingsClock?: CreateAppOptions['meetingsClock'];
} = {}) {
  const dir = dataDir ?? await mkdtemp(join(tmpdir(), 'p01-integration-'));
  dataDirs.add(dir);
  const app = await createApp({
    env: {
      HOST: '127.0.0.1',
      PORT: '0',
      ALLOWED_ORIGINS: ORIGIN,
      DATA_DIR: dir,
      MOCK_MODE: 'true',
      MOCK_FAULTS: JSON.stringify(faults),
      SESSION_RESUME_GRACE_MS: graceMs?.toString(),
      LOG_LEVEL: 'error',
      ...env,
    },
    ...(services ? { services } : {}),
    ...(logger ? { logger } : {}),
    ...(meetingsClock ? { meetingsClock } : {}),
  });
  apps.add(app);
  return { app, dataDir: dir };
}

export function request(app: AppHandle, path: string, method = 'GET') {
  return fetch(`${app.url}${path}`, { method, signal: AbortSignal.timeout(WAIT_MS) });
}

/** GET a JSON endpoint and assert 200. */
export async function getJson<T>(app: AppHandle, path: string): Promise<T> {
  const response = await request(app, path);
  expect(response.status).toBe(200);
  return await response.json() as T;
}

/** GET a download and assert status, content type and attachment disposition. Returns body and filename. */
export async function getDownload(app: AppHandle, path: string, contentType: string) {
  const response = await request(app, path);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-type')).toBe(`${contentType}; charset=utf-8`);
  const disposition = response.headers.get('content-disposition') ?? '';
  const filename = /^attachment; filename="(.+)"$/.exec(disposition)?.[1];
  expect(filename, `Content-Disposition: ${disposition}`).toBeTruthy();
  return { body: await response.text(), filename: filename! };
}

export class MeetingClient {
  readonly messages: ServerMessageV3[] = [];
  /** Every text frame exactly as received (for wire-level checks). */
  readonly rawFrames: string[] = [];

  private constructor(readonly socket: WebSocket) {
    socket.on('message', (data) => {
      const raw = data.toString();
      this.rawFrames.push(raw);
      this.messages.push(JSON.parse(raw) as ServerMessageV3);
    });
  }

  static async connect(app: AppHandle, headers: Record<string, string> = {}) {
    const socket = new WebSocket(app.url.replace(/^http/, 'ws') + WS_PATH, {
      origin: ORIGIN,
      headers,
      handshakeTimeout: WAIT_MS,
    });
    clients.add(socket);
    const client = new MeetingClient(socket);
    await once(socket, 'open');
    return client;
  }

  send(message: ClientMessage) {
    this.socket.send(JSON.stringify(message));
  }

  sendAudio(frames: number) {
    for (let frame = 0; frame < frames; frame++) this.socket.send(SILENCE_FRAME);
  }

  async streamAudio(frames: number) {
    const start = performance.now();
    for (let frame = 1; frame <= frames; frame++) {
      // Keep audio time close to wall time so the server's pipelineMs is meaningful.
      const remaining = start + frame * AUDIO_FRAME_DURATION_MS - performance.now();
      if (remaining > 0) await delay(remaining);
      this.sendAudio(1);
    }
  }

  ofType<T extends ServerMessageV3['type']>(type: T): Message<T>[] {
    return this.messages.filter((message): message is Message<T> => message.type === type);
  }

  async waitFor<T extends ServerMessageV3['type']>(
    type: T,
    predicate: (message: Message<T>) => boolean = () => true,
    after?: ServerMessageV3,
    timeoutMs = WAIT_MS,
  ): Promise<Message<T>> {
    const start = after ? this.messages.indexOf(after) + 1 : 0;
    const find = () => this.messages.slice(start).find((message): message is Message<T> =>
      message.type === type && predicate(message as Message<T>),
    );
    await expect.poll(find, { interval: 10, timeout: timeoutMs, message: `Waiting for ${type}` }).toBeDefined();
    return find()!;
  }

  async disconnect() {
    const closed = once(this.socket, 'close');
    this.socket.terminate();
    await closed;
  }

  resume({ sessionId, resumeToken }: SessionStartedMessage, protocolVersion: number = PROTOCOL_VERSION) {
    this.send({ type: 'session.resume', protocolVersion, sessionId, resumeToken } as ClientMessage);
  }
}

export async function startMeeting(
  app: AppHandle,
  notesLanguages?: LanguageCode[],
  { protocolVersion = PROTOCOL_VERSION, diarization, cookie, config }: { protocolVersion?: number; diarization?: boolean; cookie?: string; config?: Record<string, unknown> } = {},
) {
  const client = await MeetingClient.connect(app, cookie ? { cookie } : {});
  client.send({
    type: 'session.start',
    protocolVersion,
    config: {
      ...(diarization === undefined ? {} : { diarization }),
      sourceLanguage: 'tr',
      targetLanguage: 'en',
      bidirectional: true,
      audioSources: ['mic'],
      ...(notesLanguages ? { notesLanguages } : {}),
      ...config,
    },
    audio: AUDIO_FORMAT,
  } as ClientMessage);
  const started = await client.waitFor('session.started');
  return { client, started };
}

/** Fetch with an optional session cookie / bearer token; JSON bodies are serialised. */
export function api(
  app: AppHandle,
  path: string,
  { method = 'GET', cookie, bearer, body }: { method?: string; cookie?: string; bearer?: string; body?: unknown } = {},
) {
  return fetch(`${app.url}${path}`, {
    method,
    headers: {
      ...(cookie ? { Cookie: cookie } : {}),
      ...(bearer ? { Authorization: `Bearer ${bearer}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(WAIT_MS),
  });
}

/** Sign up and return the user plus the `name=value` cookie. */
export async function signup(app: AppHandle, name: string, email: string, password = 'password-123') {
  const response = await api(app, '/api/auth/signup', { method: 'POST', body: { name, email, password } });
  expect(response.status).toBe(201);
  const { user } = await response.json() as { user: { id: string } };
  return { user, cookie: (response.headers.get('set-cookie') ?? '').split(';')[0]!, password, email };
}

/** Run a complete mock meeting (audio, N finals, end, notes ready). Returns the session id and the final segment texts. */
export async function runMeeting(app: AppHandle, { cookie, sentences = 1 }: { cookie?: string; sentences?: number } = {}) {
  const { client, started } = await startMeeting(app, undefined, cookie ? { cookie } : {});
  const texts: string[] = [];
  for (let i = 0; i < sentences; i++) {
    client.sendAudio(30);
    const { segment } = await client.waitFor('transcript.final', ({ segment: s }) => s.index === i);
    texts.push(segment.text);
    await client.waitFor('translation.final', (message) => message.segmentId === segment.id);
  }
  client.send({ type: 'session.end' });
  await client.waitFor('notes.status', ({ notes }) => notes.variants.every(({ status }) => status === 'ready'));
  return { client, sessionId: started.sessionId, texts, started };
}
