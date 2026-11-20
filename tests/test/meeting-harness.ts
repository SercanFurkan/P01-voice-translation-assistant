import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createApp, type AppHandle } from '@p01/backend';
import {
  AUDIO_FORMAT,
  AUDIO_FRAME_BYTES,
  AUDIO_FRAME_DURATION_MS,
  PROTOCOL_VERSION,
  WS_PATH,
  type ClientMessage,
  type MockFaults,
  type ServerMessage,
  type SessionStartedMessage,
} from '@p01/shared';
import { afterEach, expect } from 'vitest';
import { WebSocket } from 'ws';

const ORIGIN = 'http://127.0.0.1:5173';
const SILENCE_FRAME = Buffer.alloc(AUDIO_FRAME_BYTES);
const WAIT_MS = 3000;

type Message<T extends ServerMessage['type']> = Extract<ServerMessage, { type: T }>;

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

export async function boot({ faults, graceMs, dataDir }: {
  faults?: MockFaults;
  graceMs?: number;
  dataDir?: string;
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
    },
  });
  apps.add(app);
  return { app, dataDir: dir };
}

export function request(app: AppHandle, path: string, method = 'GET') {
  return fetch(`${app.url}${path}`, { method, signal: AbortSignal.timeout(WAIT_MS) });
}

export class MeetingClient {
  readonly messages: ServerMessage[] = [];

  private constructor(readonly socket: WebSocket) {
    socket.on('message', (data) => this.messages.push(JSON.parse(data.toString()) as ServerMessage));
  }

  static async connect(app: AppHandle) {
    const socket = new WebSocket(app.url.replace(/^http/, 'ws') + WS_PATH, {
      origin: ORIGIN,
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

  ofType<T extends ServerMessage['type']>(type: T): Message<T>[] {
    return this.messages.filter((message): message is Message<T> => message.type === type);
  }

  async waitFor<T extends ServerMessage['type']>(
    type: T,
    predicate: (message: Message<T>) => boolean = () => true,
    after?: ServerMessage,
  ): Promise<Message<T>> {
    const start = after ? this.messages.indexOf(after) + 1 : 0;
    const find = () => this.messages.slice(start).find((message): message is Message<T> =>
      message.type === type && predicate(message as Message<T>),
    );
    await expect.poll(find, { interval: 10, timeout: WAIT_MS, message: `Waiting for ${type}` }).toBeDefined();
    return find()!;
  }

  async disconnect() {
    const closed = once(this.socket, 'close');
    this.socket.terminate();
    await closed;
  }

  resume({ sessionId, resumeToken }: SessionStartedMessage) {
    this.send({ type: 'session.resume', protocolVersion: PROTOCOL_VERSION, sessionId, resumeToken });
  }
}

export async function startMeeting(app: AppHandle) {
  const client = await MeetingClient.connect(app);
  client.send({
    type: 'session.start',
    protocolVersion: PROTOCOL_VERSION,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'] },
    audio: AUDIO_FORMAT,
  });
  const started = await client.waitFor('session.started');
  return { client, started };
}
