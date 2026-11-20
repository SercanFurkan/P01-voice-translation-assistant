import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { TestClient, startMessage } from './helpers/ws-client';

let app: RunningApp | undefined;
const clients: TestClient[] = [];

async function boot(env: Record<string, string | undefined> = {}) {
  const full = { MOCK_MODE: 'true', ...env };
  app = await startTestApp(full, createSpeechServices(full));
  return app;
}
async function connect(options = {}) {
  const c = await TestClient.connect(app!.url, options);
  clients.push(c);
  return c;
}

afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  await app?.close();
  app = undefined;
});

describe('upgrade checks', () => {
  it('accepts connections without Origin (non-browser) and with an allowed Origin', async () => {
    await boot();
    await connect();
    await connect({ headers: { Origin: 'http://localhost:5173' } });
    expect(app!.gateway.connectionCount).toBe(2);
  });

  it('rejects a foreign Origin with 403', async () => {
    await boot();
    expect(await TestClient.rejectedStatus(app!.url, { headers: { Origin: 'http://evil.example' } })).toBe(403);
  });

  it('honours ALLOWED_ORIGINS from env', async () => {
    await boot({ ALLOWED_ORIGINS: 'http://my.app' });
    expect(await TestClient.rejectedStatus(app!.url, { headers: { Origin: 'http://localhost:5173' } })).toBe(403);
    await connect({ headers: { Origin: 'http://my.app' } });
  });

  it('404 for any path other than /ws', async () => {
    await boot();
    expect(await TestClient.rejectedStatus(app!.url, {}, '/other')).toBe(404);
  });
});

describe('ping / pong', () => {
  it('echoes t and adds serverTime, before any session exists', async () => {
    await boot();
    const c = await connect();
    c.send({ type: 'ping', t: 4242 });
    const pong = await c.waitFor('pong');
    expect(pong.t).toBe(4242);
    expect(Math.abs(pong.serverTime - Date.now())).toBeLessThan(2000);
  });
});

describe('session.start', () => {
  it('replies session.started then status, using mock services', async () => {
    await boot();
    const c = await connect();
    c.send(startMessage());
    const started = await c.waitFor('session.started');
    const status = await c.waitFor('status');

    expect(c.messages.map((m) => m.type).slice(0, 2)).toEqual(['session.started', 'status']);
    expect(started.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(started.resumeToken.length).toBeGreaterThanOrEqual(32);
    expect(started.config).toEqual({
      sourceLanguage: 'tr',
      targetLanguage: 'en',
      bidirectional: true,
      summaryLanguage: 'en',
      audioSources: ['mic'],
      translatePartials: false,
    });
    expect(started.services.stt.mode).toBe('mock');
    expect(started.downloads).toEqual({
      markdown: `/api/sessions/${started.sessionId}/transcript?format=md`,
      text: `/api/sessions/${started.sessionId}/transcript?format=txt`,
    });
    expect(status).toMatchObject({ sessionId: started.sessionId, state: 'active', stt: 'connected', translation: 'ok' });
  });

  it('a second session.start on the same connection is a non-fatal INVALID_STATE', async () => {
    await boot();
    const c = await connect();
    c.send(startMessage());
    await c.waitFor('session.started');
    c.send(startMessage());
    const err = await c.waitFor('error');
    expect(err).toMatchObject({ fatal: false, error: { code: 'INVALID_STATE' } });
    expect(c.ws.readyState).toBe(c.ws.OPEN);
  });

  it('fatal errors close the socket: unsupported language, protocol version, audio format', async () => {
    await boot();
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ config: { sourceLanguage: 'xx', targetLanguage: 'en', audioSources: ['mic'] } }, 'UNSUPPORTED_LANGUAGE'],
      [{ protocolVersion: 99 }, 'UNSUPPORTED_PROTOCOL_VERSION'],
      [{ audio: { encoding: 'pcm_s16le', sampleRate: 44100, channels: 1 } }, 'INVALID_AUDIO_FORMAT'],
    ];
    for (const [over, code] of cases) {
      const c = await connect();
      c.send(startMessage(over));
      const err = await c.waitFor('error');
      expect(err).toMatchObject({ fatal: true, error: { code } });
      const closed = await c.waitClosed();
      expect(closed.code).toBe(1008);
      expect(c.ofType('session.started')).toHaveLength(0);
    }
  });

  it('STT open failure is fatal and leaves no session behind', async () => {
    await boot({ MOCK_FAULTS: '{"sttOpenError":"STT_AUTH_FAILED"}' });
    const c = await connect();
    c.send(startMessage());
    const err = await c.waitFor('error');
    expect(err).toMatchObject({ fatal: true, error: { code: 'STT_AUTH_FAILED', retryable: false } });
    expect((await c.waitClosed()).code).toBe(1011);
    expect(app!.context.sessions.runningCount()).toBe(0);
  });

  it('enforces the concurrent session limit', async () => {
    await boot();
    for (let i = 0; i < 5; i++) {
      const c = await connect();
      c.send(startMessage());
      await c.waitFor('session.started');
    }
    const extra = await connect();
    extra.send(startMessage());
    const err = await extra.waitFor('error');
    expect(err).toMatchObject({ fatal: true, error: { code: 'SESSION_LIMIT_REACHED' } });
  });
});

describe('message validation', () => {
  it('binary audio before session.start is INVALID_STATE (non-fatal, frame dropped)', async () => {
    await boot();
    const c = await connect();
    c.sendAudio(3200);
    const err = await c.waitFor('error');
    expect(err).toMatchObject({ fatal: false, error: { code: 'INVALID_STATE' } });
    expect(c.ws.readyState).toBe(c.ws.OPEN);
  });

  it('bad audio frames (odd, empty, too large) are non-fatal INVALID_AUDIO_FORMAT', async () => {
    await boot();
    const c = await connect();
    c.send(startMessage());
    await c.waitFor('session.started');
    c.sendAudio(3201);
    c.sendAudio(0);
    c.sendAudio(32_002);
    await new Promise((r) => setTimeout(r, 150));
    const errs = c.ofType('error');
    expect(errs).toHaveLength(3);
    expect(errs.every((e) => !e.fatal && e.error.code === 'INVALID_AUDIO_FORMAT')).toBe(true);
    c.sendAudio(3200);
    c.send({ type: 'ping', t: 1 });
    await c.waitFor('pong');
    expect(c.ofType('error')).toHaveLength(3);
  });

  it('valid audio frames are counted by the session', async () => {
    await boot();
    const c = await connect();
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    c.sendAudioMs(1000);
    c.send({ type: 'ping', t: 1 });
    await c.waitFor('pong');
    expect(app!.context.sessions.get(sessionId)!.audioMsReceived).toBe(1000);
  });

  it('unparseable JSON is fatal and closes with 1008', async () => {
    await boot();
    const c = await connect();
    c.sendRaw('{not json');
    expect(await c.waitFor('error')).toMatchObject({ fatal: true, error: { code: 'INVALID_MESSAGE' } });
    expect((await c.waitClosed()).code).toBe(1008);
  });

  it('wrong shape / unknown type is a non-fatal INVALID_MESSAGE', async () => {
    await boot();
    const c = await connect();
    c.send({ type: 'nope' });
    expect(await c.waitFor('error')).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE' } });
    expect(c.ws.readyState).toBe(c.ws.OPEN);
  });

  it('text frames over 64 KB are rejected (fatal)', async () => {
    await boot();
    const c = await connect();
    c.sendRaw(JSON.stringify({ type: 'ping', t: 1, pad: 'x'.repeat(70_000) }));
    expect(await c.waitFor('error')).toMatchObject({ fatal: true, error: { code: 'INVALID_MESSAGE' } });
    await c.waitClosed();
  });

  it('session.end / translation.retry without a session is INVALID_STATE', async () => {
    await boot();
    const c = await connect();
    c.send({ type: 'session.end' });
    c.send({ type: 'translation.retry', segmentId: 'seg-000001' });
    await new Promise((r) => setTimeout(r, 100));
    const errs = c.ofType('error');
    expect(errs).toHaveLength(2);
    expect(errs.every((e) => e.error.code === 'INVALID_STATE' && !e.fatal)).toBe(true);
  });
});

describe('heartbeat and lifecycle', () => {
  it('terminates a socket that stops answering WS pings', async () => {
    app = await (async () => {
      const full = { MOCK_MODE: 'true' };
      const { startApp } = await import('../src/app');
      const { silentLogger } = await import('../src/log');
      return startApp({
        env: { PORT: '0', ...full },
        services: createSpeechServices(full),
        logger: silentLogger,
        wsHeartbeat: { intervalMs: 30, timeoutMs: 100 },
      });
    })();
    const c = await connect({ autoPong: false });
    const closed = await c.waitClosed(2000);
    expect(closed.code).toBe(1006);
    await vi.waitFor(() => expect(app!.gateway.connectionCount).toBe(0));
  });

  it('keeps sockets that answer pings alive', async () => {
    const { startApp } = await import('../src/app');
    const { silentLogger } = await import('../src/log');
    const full = { MOCK_MODE: 'true' };
    app = await startApp({
      env: { PORT: '0', ...full },
      services: createSpeechServices(full),
      logger: silentLogger,
      wsHeartbeat: { intervalMs: 30, timeoutMs: 100 },
    });
    const c = await connect();
    await new Promise((r) => setTimeout(r, 300));
    expect(c.closeInfo).toBeNull();
  });

  it('a closing client detaches its session', async () => {
    await boot();
    const c = await connect();
    c.send(startMessage());
    const { sessionId } = await c.waitFor('session.started');
    c.close();
    await c.waitClosed();
    await new Promise((r) => setTimeout(r, 50));
    expect(app!.context.sessions.get(sessionId)!.state).toBe('detached');
    expect(app!.gateway.connectionCount).toBe(0);
  });

  it('app.close() closes open sockets with 1001', async () => {
    await boot();
    const c = await connect();
    await app!.close();
    expect((await c.waitClosed()).code).toBe(1001);
  });
});
