import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { ApiErrorResponse, NotesResponse, SessionInfoResponse } from '@p01/shared';
import { startApp, type RunningApp } from '../src/app';
import { silentLogger } from '../src/log';
import { startTestApp } from './helpers/app';
import { makeTmpDir } from './helpers/tmp';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];

async function boot(env: Record<string, string | undefined> = {}) {
  const full = { MOCK_MODE: 'true', ...env };
  const app = await startTestApp(full, createSpeechServices(full));
  apps.push(app);
  return app;
}
async function connect(app: RunningApp) {
  const c = await TestClient.connect(app.url);
  clients.push(c);
  return c;
}
async function start(app: RunningApp) {
  const c = await connect(app);
  c.send(startMessage());
  const started = await c.waitFor('session.started');
  return { c, started };
}
const resumeMsg = (sessionId: string, resumeToken: string) => ({ type: 'session.resume', protocolVersion: 2, sessionId, resumeToken });

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

describe('session.resume', () => {
  it('after a dropped socket the session resumes with a full snapshot and keeps working', async () => {
    const app = await boot();
    const { c, started } = await start(app);
    c.sendAudioMs(3000);
    await c.waitFor('translation.final');
    c.close();
    await c.waitClosed();
    await new Promise((r) => setTimeout(r, 60));
    expect(app.context.sessions.get(started.sessionId)!.state).toBe('detached');

    const c2 = await connect(app);
    c2.send(resumeMsg(started.sessionId, started.resumeToken));
    const snap = await c2.waitFor('session.snapshot');
    expect(c2.messages.map((m) => m.type).slice(0, 2)).toEqual(['session.snapshot', 'status']);
    expect(snap).toMatchObject({ sessionId: started.sessionId, state: 'active', config: started.config, notes: { variants: [{ language: 'tr', status: 'not_started' }] } });
    expect(snap.segments).toHaveLength(1);
    expect(snap.segments[0]).toMatchObject({ id: 'seg-000001', translation: { status: 'done' } });
    expect(snap.services.stt.mode).toBe('mock');

    // audio flows again; numbering continues; timeline continues after the pause
    c2.sendAudioMs(3000);
    const fin = await c2.waitFor('transcript.final');
    expect(fin.segment).toMatchObject({ id: 'seg-000002', index: 1 });
    expect(fin.segment.startMs).toBeGreaterThanOrEqual(3000);
    await c2.waitFor('translation.final');
    expect(c2.ofType('status').at(-1)).toMatchObject({ state: 'active', stt: 'connected' });
  });

  it('a wrong token is RESUME_REJECTED (fatal) and does not disturb the session', async () => {
    const app = await boot();
    const { c, started } = await start(app);
    const c2 = await connect(app);
    c2.send(resumeMsg(started.sessionId, 'x'.repeat(43)));
    expect(await c2.waitFor('error')).toMatchObject({ fatal: true, error: { code: 'RESUME_REJECTED' } });
    await c2.waitClosed();
    expect(c.ws.readyState).toBe(c.ws.OPEN);
    expect(app.context.sessions.get(started.sessionId)!.state).toBe('active');
  });

  it('unknown session -> SESSION_NOT_FOUND (fatal)', async () => {
    const app = await boot();
    const c = await connect(app);
    c.send(resumeMsg('11111111-1111-4111-8111-111111111111', 'whatever'));
    expect(await c.waitFor('error')).toMatchObject({ fatal: true, error: { code: 'SESSION_NOT_FOUND' } });
    expect((await c.waitClosed()).code).toBe(1008);
  });

  it('ended session -> SESSION_ENDED (fatal)', async () => {
    const app = await boot();
    const { c, started } = await start(app);
    c.send({ type: 'session.end' });
    await c.waitFor('session.ended');
    const c2 = await connect(app);
    c2.send(resumeMsg(started.sessionId, started.resumeToken));
    expect(await c2.waitFor('error')).toMatchObject({ fatal: true, error: { code: 'SESSION_ENDED' } });
  });

  it('takes over a session whose old socket is still open (the old one is closed)', async () => {
    const app = await boot();
    const { c, started } = await start(app);
    const c2 = await connect(app);
    c2.send(resumeMsg(started.sessionId, started.resumeToken));
    await c2.waitFor('session.snapshot');
    expect((await c.waitClosed()).code).toBe(1000);
    expect(app.context.sessions.get(started.sessionId)!.state).toBe('active');
    c2.sendAudioMs(3000);
    await c2.waitFor('transcript.final');
  });

  it('resume on a connection that already has a session is INVALID_STATE', async () => {
    const app = await boot();
    const { c, started } = await start(app);
    c.send(resumeMsg(started.sessionId, started.resumeToken));
    expect(await c.waitFor('error')).toMatchObject({ fatal: false, error: { code: 'INVALID_STATE' } });
  });

  it('grace expiry auto-ends the session; REST then serves transcript and notes', async () => {
    const app = await boot({ SESSION_RESUME_GRACE_MS: '80' });
    const { c, started } = await start(app);
    c.sendAudioMs(3000);
    await c.waitFor('translation.final');
    c.close();
    const id = started.sessionId;
    const fetchInfo = async (): Promise<SessionInfoResponse> => (await (await fetch(`${app.url}/api/sessions/${id}`)).json()) as SessionInfoResponse;
    await vi.waitFor(async () => expect((await fetchInfo()).state).toBe('ended'), { timeout: 5000, interval: 25 });
    await vi.waitFor(
      async () => {
        const n = (await (await fetch(`${app.url}/api/sessions/${id}/notes`)).json()) as NotesResponse;
        expect(n.notes.variants[0]!.status).toBe('ready');
      },
      { timeout: 5000, interval: 25 },
    );

    const info = await fetchInfo();
    expect(info.state).toBe('ended');
    expect(info.segmentCount).toBeGreaterThanOrEqual(1);
    const notes = (await (await fetch(`${app.url}/api/sessions/${id}/notes`)).json()) as NotesResponse;
    expect(notes.notes.variants[0]).toMatchObject({ language: 'tr', status: 'ready' });
    expect(notes.finalNotes).toHaveLength(1);
    const md = await (await fetch(`${app.url}/api/sessions/${id}/transcript?format=md`)).text();
    expect(md).toContain('Herkese günaydın');
    expect(md).toContain('## Toplantı notları');

    const c2 = await connect(app);
    c2.send(resumeMsg(id, started.resumeToken));
    expect(await c2.waitFor('error')).toMatchObject({ error: { code: 'SESSION_ENDED' } });
  });
});

describe('STT drop with mock faults', () => {
  it('reconnects and replays: no lost, duplicated or overlapping finals', async () => {
    const app = await boot({ MOCK_FAULTS: '{"sttDropAfterMs":5000}' });
    const { c } = await start(app);
    c.sendAudioMs(9000);
    await c.waitFor('transcript.final', (m) => m.segment.index === 2, 5000);

    const finals = c.ofType('transcript.final').map((m) => m.segment);
    expect(finals.map((s) => s.id)).toEqual(['seg-000001', 'seg-000002', 'seg-000003']);
    expect(finals.map((s) => [s.startMs, s.endMs])).toEqual([
      [0, 3000],
      [3000, 6000],
      [6000, 9000],
    ]);
    const reconnecting = await c.waitFor('status', (message) => message.stt === 'reconnecting');
    await c.waitFor('status', (message) => message.stt === 'connected' && c.messages.indexOf(message) > c.messages.indexOf(reconnecting));
    expect(c.ofType('error')).toEqual([]);
    // the open partial of the dropped stream was cleared before the replay
    const partials = c.ofType('transcript.partial');
    expect(partials.some((p) => p.text === '')).toBe(true);
    // every final gets translated once
    await c.waitFor('translation.final', (m) => m.segmentId === 'seg-000003');
    expect(new Set(c.ofType('translation.final').map((m) => m.segmentId)).size).toBe(3);
  });

  it('a mock STT open fault at start is fatal (auth) and leaves the server healthy', async () => {
    const app = await boot({ MOCK_FAULTS: '{"sttOpenError":"STT_QUOTA_EXCEEDED"}' });
    const c = await connect(app);
    c.send(startMessage());
    expect(await c.waitFor('error')).toMatchObject({ fatal: true, error: { code: 'STT_QUOTA_EXCEEDED', retryable: false } });
    expect((await fetch(`${app.url}/api/health`)).status).toBe(200);
  });
});

describe('static frontend', () => {
  async function bootWithDist(files: Record<string, string>) {
    const dist = makeTmpDir('p01-dist-');
    for (const [name, content] of Object.entries(files)) {
      const full = join(dist, name);
      mkdirSync(join(full, '..'), { recursive: true });
      writeFileSync(full, content);
    }
    const app = await startApp({
      env: { PORT: '0', MOCK_MODE: 'true', DATA_DIR: makeTmpDir('p01-data-') },
      services: createSpeechServices({ MOCK_MODE: 'true' }),
      logger: silentLogger,
      frontendDistDir: dist,
    });
    apps.push(app);
    return app;
  }

  it('serves index.html at / with no-cache, hashed assets as immutable, correct content types', async () => {
    const app = await bootWithDist({
      'index.html': '<!doctype html><title>P01</title>',
      'assets/app-abc123.js': 'console.log(1)',
      'assets/app-abc123.css': 'body{}',
      'favicon.svg': '<svg/>',
    });
    const root = await fetch(`${app.url}/`);
    expect(root.status).toBe(200);
    expect(root.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(root.headers.get('cache-control')).toBe('no-cache');
    expect(await root.text()).toContain('<title>P01</title>');

    const js = await fetch(`${app.url}/assets/app-abc123.js`);
    expect(js.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(js.headers.get('cache-control')).toContain('immutable');
    expect((await fetch(`${app.url}/assets/app-abc123.css`)).headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect((await fetch(`${app.url}/favicon.svg`)).headers.get('content-type')).toBe('image/svg+xml');
  });

  it('falls back to index.html for SPA routes, but 404s missing files and /api paths', async () => {
    const app = await bootWithDist({ 'index.html': 'INDEX' });
    expect(await (await fetch(`${app.url}/some/client/route`)).text()).toBe('INDEX');
    expect((await fetch(`${app.url}/assets/missing.js`)).status).toBe(404);
    const api = await fetch(`${app.url}/api/unknown`);
    expect(api.status).toBe(404);
    expect(((await api.json()) as ApiErrorResponse).error.code).toBe('NOT_FOUND');
    expect((await fetch(`${app.url}/api/health`)).status).toBe(200);
  });

  it('blocks path traversal and non-GET methods', async () => {
    const app = await bootWithDist({ 'index.html': 'INDEX' });
    const traversal = await fetch(`${app.url}/..%2f..%2fpackage.json`);
    expect(traversal.status).not.toBe(200);
    const raw = await new Promise<string>((resolve) => {
      import('node:net').then(({ connect: tcp }) => {
        const sock = tcp(app.port, '127.0.0.1', () => sock.write('GET /../../package.json HTTP/1.1\r\nHost: x\r\nConnection: close\r\n\r\n'));
        let data = '';
        sock.on('data', (d) => (data += d.toString()));
        sock.on('close', () => resolve(data));
      });
    });
    expect(raw).not.toContain('"workspaces"');
    expect((await fetch(`${app.url}/`, { method: 'POST' })).status).toBe(404);
  });

  it('HEAD works and returns no body', async () => {
    const app = await bootWithDist({ 'index.html': 'INDEX' });
    const res = await fetch(`${app.url}/`, { method: 'HEAD' });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-length')).toBe('5');
    expect(await res.text()).toBe('');
  });

  it('without a dist folder, / is a clean 404 and the API keeps working', async () => {
    const app = await startApp({
      env: { PORT: '0', MOCK_MODE: 'true', DATA_DIR: makeTmpDir('p01-data-') },
      services: createSpeechServices({ MOCK_MODE: 'true' }),
      logger: silentLogger,
      frontendDistDir: join(makeTmpDir(), 'does-not-exist'),
    });
    apps.push(app);
    expect((await fetch(`${app.url}/`)).status).toBe(404);
    expect((await fetch(`${app.url}/api/health`)).status).toBe(200);
  });
});
