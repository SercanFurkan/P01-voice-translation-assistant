import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApp, type AppHandle, type CreateAppOptions } from '@p01/backend';
import { createSpeechServices } from '@p01/speech';

export const EXT_ORIGIN = `chrome-extension://${'a'.repeat(32)}`;

/** Complete safe production env. Keys are dummy strings: the services are injected mocks, nothing talks to a provider. */
export function safeProdEnv(dataDir: string, overrides: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string | undefined> = {
    NODE_ENV: 'production',
    HOST: '127.0.0.1',
    PORT: '0',
    DATA_DIR: dataDir,
    DATABASE_PATH: join(dataDir, 'minuvo.db'),
    AUTH_REQUIRED: 'true',
    SONIOX_API_KEY: 'soniox-dummy-key-value',
    ANTHROPIC_API_KEY: 'anthropic-dummy-key-value',
    PUBLIC_BASE_URL: 'https://app.example.com',
    ALLOWED_ORIGINS: `https://app.example.com,${EXT_ORIGIN}`,
    TRUST_PROXY: 'loopback',
    DAILY_COST_LIMIT_USD: '50',
    SESSION_RETENTION_DAYS: '90',
    METRICS_TOKEN: 'm'.repeat(40),
    LOG_LEVEL: 'error',
    ...overrides,
  };
  for (const key of Object.keys(env)) if (env[key] === undefined) delete env[key];
  return env as Record<string, string>;
}

export const tmpDir = (prefix = 'p01-qa-') => mkdtemp(join(tmpdir(), prefix));

/** Mock services built from a mock-mode env (the production env itself carries dummy keys). */
export const mockServices = () => createSpeechServices({ MOCK_MODE: 'true', LIVE_NOTES: 'false' });

export async function startProd(
  overrides: Record<string, string | undefined> = {},
  extra: Partial<CreateAppOptions> = {},
  dataDir?: string,
): Promise<{ app: AppHandle; dataDir: string }> {
  const dir = dataDir ?? (await tmpDir());
  const app = await createApp({ env: safeProdEnv(dir, overrides), services: mockServices(), ...extra });
  return { app, dataDir: dir };
}

import { once } from 'node:events';
import { AUDIO_FORMAT, AUDIO_FRAME_BYTES, PROTOCOL_VERSION, WS_PATH, type ClientMessage, type ServerMessageV3 } from '@p01/shared';
import { WebSocket } from 'ws';

export const PUBLIC_ORIGIN = 'https://app.example.com';

export const CONSENT = () => ({ noticeVersion: '2026-12-02.1', method: 'user_confirmed' as const, confirmedAt: new Date().toISOString() });

/** Minimal WS client for production-config apps (Origin = the public origin, which production allows). */
export class ProdClient {
  readonly messages: ServerMessageV3[] = [];
  private constructor(readonly socket: WebSocket) {
    socket.on('message', (d) => this.messages.push(JSON.parse(d.toString()) as ServerMessageV3));
  }
  static async connect(app: AppHandle, cookie?: string): Promise<ProdClient> {
    const socket = new WebSocket(app.url.replace(/^http/, 'ws') + WS_PATH, { origin: PUBLIC_ORIGIN, headers: cookie ? { cookie } : {}, handshakeTimeout: 3000 });
    const client = new ProdClient(socket);
    await once(socket, 'open');
    return client;
  }
  send(m: ClientMessage | Record<string, unknown>) { this.socket.send(JSON.stringify(m)); }
  sendAudio(frames: number) { for (let i = 0; i < frames; i++) this.socket.send(Buffer.alloc(AUDIO_FRAME_BYTES)); }
  async waitFor<T extends ServerMessageV3['type']>(type: T, pred: (m: Extract<ServerMessageV3, { type: T }>) => boolean = () => true, timeoutMs = 4000) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const hit = this.messages.find((m): m is Extract<ServerMessageV3, { type: T }> => m.type === type && pred(m as never));
      if (hit) return hit;
      if (Date.now() > deadline) throw new Error(`timeout waiting for ${type}; got ${this.messages.map((m) => m.type).join(',')}`);
      await new Promise((r) => setTimeout(r, 10));
    }
  }
  close() { this.socket.terminate(); }
}

/** Complete mock meeting on a production-config app: consent, audio, finals + translations, end, notes ready. */
export async function runConsentedMeeting(app: AppHandle, cookie?: string, sentences = 1) {
  const client = await ProdClient.connect(app, cookie);
  client.send({
    type: 'session.start',
    protocolVersion: PROTOCOL_VERSION,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'], consent: CONSENT() },
    audio: AUDIO_FORMAT,
  } as ClientMessage);
  const started = await client.waitFor('session.started');
  const texts: string[] = [];
  for (let i = 0; i < sentences; i++) {
    client.sendAudio(30);
    const { segment } = await client.waitFor('transcript.final', ({ segment: s }) => s.index === i);
    texts.push(segment.text);
    await client.waitFor('translation.final', (m) => m.segmentId === segment.id);
  }
  client.send({ type: 'session.end' });
  await client.waitFor('notes.status', ({ notes }) => notes.variants.every(({ status }) => status === 'ready'));
  return { client, sessionId: started.sessionId, texts, started };
}
