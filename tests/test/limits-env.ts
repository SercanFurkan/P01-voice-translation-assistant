import { once } from 'node:events';
import { rm } from 'node:fs/promises';
import { createApp, type AppHandle } from '@p01/backend';
import { createSpeechServices } from '@p01/speech';
import { AUDIO_FORMAT, AUDIO_FRAME_DURATION_MS, PROTOCOL_VERSION, WS_PATH, type ClientMessage, type ServerMessageV3, type SpeechServices } from '@p01/shared';
import { WebSocket } from 'ws';
import { afterEach } from 'vitest';
import { MeetingClient, signup } from './meeting-harness';
import { tmpDir } from './prod-env';

export const T_START = Date.UTC(2026, 11, 4, 22, 0, 0); // 2 h before UTC midnight
export const DAY_MS = 86_400_000;
export const ORIGIN = 'http://127.0.0.1:5173';

/** 10 micro-USD per audio millisecond; LLM calls are free so cost is exactly audio time. */
export const PRICES = { sttUsdPerHour: { 'stt-rt-v6': 36 }, llm: {} };

/** Mock services that present themselves as real so the usage ledger prices them. */
export function pricedMockServices(): SpeechServices {
  const s = createSpeechServices({ MOCK_MODE: 'true', LIVE_NOTES: 'false' });
  const real = <T extends { mode: 'real' | 'mock' }>(m: T): T => ({ ...m, mode: 'real' });
  return { ...s, modes: { ...s.modes, stt: real(s.modes.stt), translator: real(s.modes.translator), notes: real(s.modes.notes) } };
}

export interface Harness {
  app: AppHandle;
  clock: { v: number; now(): number };
  ana: { cookie: string };
  bob: { cookie: string };
}

const apps: AppHandle[] = [];
const dirs: string[] = [];
const clients: MeetingClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.socket.terminate();
  await Promise.all(apps.splice(0).map((a) => a.close()));
  await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

export async function bootLimits(env: Record<string, string> = {}): Promise<Harness> {
  const dir = await tmpDir();
  dirs.push(dir);
  const clock = { v: T_START, now() { return this.v; } };
  const app = await createApp({
    env: { HOST: '127.0.0.1', PORT: '0', DATA_DIR: dir, MOCK_MODE: 'true', LIVE_NOTES: 'false', LOG_LEVEL: 'error', ALLOWED_ORIGINS: ORIGIN, AUTH_REQUIRED: 'true', ...env },
    services: pricedMockServices(),
    usageClock: { now: () => clock.v },
    usagePrices: PRICES,
  });
  apps.push(app);
  const ana = await signup(app, 'Ana', 'ana@example.com');
  const bob = await signup(app, 'Bob', 'bob@example.com');
  return { app, clock, ana, bob };
}

export type StartOutcome =
  | { ok: true; client: MeetingClient; started: Extract<ServerMessageV3, { type: 'session.started' }> }
  | { ok: false; client: MeetingClient; error: Extract<ServerMessageV3, { type: 'error' }>['error'] };

/** session.start over a real WebSocket; resolves with either the started message or the fatal error. */
export async function tryStart(app: AppHandle, cookie: string, headers: Record<string, string> = {}): Promise<StartOutcome> {
  const client = await MeetingClient.connect(app, { cookie, ...headers });
  clients.push(client);
  client.send({
    type: 'session.start',
    protocolVersion: PROTOCOL_VERSION,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'] },
    audio: AUDIO_FORMAT,
  } as ClientMessage);
  const first = await Promise.race([client.waitFor('session.started'), client.waitFor('error')]);
  if (first.type === 'session.started') return { ok: true, client, started: first };
  return { ok: false, client, error: (first as Extract<ServerMessageV3, { type: 'error' }>).error };
}

/** Sends `ms` of silent audio as fast as the socket takes it (100 ms frames). */
export function burstAudio(client: MeetingClient, ms: number): void {
  client.sendAudio(Math.ceil(ms / AUDIO_FRAME_DURATION_MS));
}

/** Upgrade attempt: resolves with the HTTP status of a refusal or 'open' (the socket is kept in `keep`). */
export async function upgrade(app: AppHandle, headers: Record<string, string>, keep: WebSocket[]): Promise<number | 'open'> {
  const ws = new WebSocket(app.url.replace(/^http/, 'ws') + WS_PATH, { origin: ORIGIN, headers });
  ws.on('error', () => {});
  return await new Promise((resolve) => {
    ws.once('open', () => { keep.push(ws); resolve('open'); });
    ws.once('unexpected-response', (_req, res) => { res.resume(); resolve(res.statusCode ?? 0); });
  });
}
export { once };
