import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { AUDIO_FORMAT, WS_PATH, PROTOCOL_VERSION, type ServerMessageV3, type SessionInfoResponse } from '@p01/shared';
import { afterAll, afterEach, expect, it } from 'vitest';
import { WebSocket } from 'ws';
import { boot, getDownload, getJson, MeetingClient } from './meeting-harness';

const MAIN = fileURLToPath(new URL('../../backend/src/main.ts', import.meta.url));
// `--import` takes a module specifier: a file URL, because a Windows path (C:\...) would be read as URL scheme "c:".
const TSX = new URL('../../node_modules/tsx/dist/loader.mjs', import.meta.url).href;
const ORIGIN = 'http://127.0.0.1:5173';
const children = new Set<ChildProcess>();
const dirs: string[] = [];

afterEach(async () => {
  // A child that is still running holds the database open; wait until it is gone, not just signalled.
  await Promise.all([...children].map(async (child) => {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const exited = once(child, 'exit');
    child.kill('SIGKILL');
    await exited;
  }));
  children.clear();
});

// After every afterEach: the harness's own afterEach closes the restarted in-process apps (and their database) first;
// Windows cannot delete a folder with an open database in it.
afterAll(async () => {
  await Promise.all(dirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })));
});

async function freePort(): Promise<number> {
  const server = createServer();
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const { port } = server.address() as { port: number };
  server.close();
  await once(server, 'close');
  return port;
}

/** Runs the real entry point (backend/src/main.ts) as a child process on `dataDir`. */
async function spawnApp(dataDir: string) {
  const port = await freePort();
  const child = spawn(process.execPath, ['--import', TSX, MAIN], {
    cwd: dataDir, // no .env is ever read from the repository
    env: {
      PATH: process.env.PATH ?? '', HOME: dataDir,
      HOST: '127.0.0.1', PORT: String(port), ALLOWED_ORIGINS: ORIGIN, DATA_DIR: dataDir, MOCK_MODE: 'true', LOG_LEVEL: 'error',
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  children.add(child);
  let stderr = '';
  child.stderr!.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const url = `http://127.0.0.1:${port}`;
  await expect.poll(async () => {
    if (child.exitCode !== null) throw new Error(`child exited early: ${stderr.slice(0, 300)}`);
    try { return (await fetch(`${url}/api/health`)).status; } catch { return 0; }
  }, { timeout: 20_000, interval: 100 }).toBe(200);
  return { child, url };
}

async function kill9(child: ChildProcess) {
  const exited = once(child, 'exit');
  child.kill('SIGKILL');
  const [, signal] = await exited;
  expect(signal).toBe('SIGKILL');
}

/** A websocket client that records messages, against a child app (the harness client wants an in-process handle). */
async function connect(url: string) {
  const socket = new WebSocket(url.replace(/^http/, 'ws') + WS_PATH, { origin: ORIGIN });
  const messages: ServerMessageV3[] = [];
  socket.on('message', (data) => messages.push(JSON.parse(data.toString()) as ServerMessageV3));
  await once(socket, 'open');
  return { socket, messages };
}

const finals = (messages: ServerMessageV3[]) =>
  messages.flatMap((message) => (message.type === 'transcript.final' ? [message.segment] : []));

async function until<T>(read: () => T | undefined, what: string, timeout = 15_000): Promise<T> {
  await expect.poll(read, { timeout, interval: 20, message: what }).toBeDefined();
  return read()!;
}

it.each([3, 5])('survives SIGKILL after %i transcript.final: the restarted app serves at least those segments', async (n) => {
  const dataDir = await mkdtemp(join(tmpdir(), 'p01-crash-'));
  dirs.push(dataDir);
  const { child, url } = await spawnApp(dataDir);
  const { socket, messages } = await connect(url);
  socket.send(JSON.stringify({
    type: 'session.start', protocolVersion: PROTOCOL_VERSION, audio: AUDIO_FORMAT,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'] },
  }));
  const started = await until(() => messages.find((m) => m.type === 'session.started'), 'session.started');
  const sessionId = (started as { sessionId: string }).sessionId;

  const silence = Buffer.alloc(3200);
  for (let i = 0; finals(messages).length < n && i < 400; i++) {
    for (let f = 0; f < 30; f++) socket.send(silence);
    await until(() => (finals(messages).length > i ? true : undefined), `final #${i + 1}`);
  }
  const seen = finals(messages);
  expect(seen.length).toBeGreaterThanOrEqual(n);

  await kill9(child); // no shutdown hooks, no flush, no db.close()
  socket.terminate();

  // The database holds the received segments contiguously from index 0, read by a plain second connection.
  const raw = new DatabaseSync(join(dataDir, 'minuvo.db'), { readOnly: true });
  const idx = (raw.prepare('SELECT idx FROM segments WHERE session_id = ? ORDER BY idx').all(sessionId) as Array<{ idx: number }>).map((r) => r.idx);
  raw.close();
  expect(idx.length).toBeGreaterThanOrEqual(seen.length);
  expect(idx).toEqual(idx.map((_, position) => position));

  // Restart on the same files.
  const { app } = await boot({ dataDir });
  const info = await getJson<SessionInfoResponse>(app, `/api/sessions/${sessionId}`);
  expect(info.segmentCount).toBeGreaterThanOrEqual(seen.length);
  expect(info.state).toBe('failed'); // the meeting died with the process
  const markdown = await getDownload(app, info.downloads.markdown, 'text/markdown');
  for (const segment of seen) expect(markdown.body).toContain(segment.text);
  const text = await getDownload(app, info.downloads.text, 'text/plain');
  expect(text.body).toContain(seen[0]!.text);
  const list = await getJson<{ items: Array<{ sessionId: string; state: string }> }>(app, '/api/sessions');
  expect(list.items).toMatchObject([{ sessionId, state: 'failed' }]);
  // Search finds the text that was acknowledged before the crash.
  const hits = await getJson<{ items: Array<{ sessionId: string }> }>(app, `/api/sessions/search?q=${encodeURIComponent(seen[0]!.text.split(' ')[0]!)}`);
  expect(hits.items.map((hit) => hit.sessionId)).toContain(sessionId);
  // Translations that were in flight are reported as interrupted, never as pending forever.
  const hardened = await getJson<{ finalNotes: unknown[]; notes: { variants: Array<{ status: string }> } }>(app, `/api/sessions/${sessionId}/notes`);
  expect(hardened.notes.variants[0]!.status).not.toBe('pending');
}, 60_000);

it('a restarted app lets the user start a new meeting next to the crashed one', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'p01-crash-'));
  dirs.push(dataDir);
  const { child, url } = await spawnApp(dataDir);
  const first = await connect(url);
  first.socket.send(JSON.stringify({
    type: 'session.start', protocolVersion: PROTOCOL_VERSION, audio: AUDIO_FORMAT,
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'] },
  }));
  await until(() => first.messages.find((m) => m.type === 'session.started'), 'session.started');
  await kill9(child);
  first.socket.terminate();

  const { app } = await boot({ dataDir });
  const client = await MeetingClient.connect(app);
  client.send({ type: 'session.start', protocolVersion: PROTOCOL_VERSION, audio: AUDIO_FORMAT, config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'] } } as never);
  await client.waitFor('session.started');
  client.sendAudio(30);
  await client.waitFor('transcript.final');
  const list = await getJson<{ items: unknown[] }>(app, '/api/sessions');
  expect(list.items).toHaveLength(2);
}, 60_000);
