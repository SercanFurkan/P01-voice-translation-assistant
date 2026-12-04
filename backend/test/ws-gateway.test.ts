import { afterEach, describe, expect, it, vi } from 'vitest';
import { createSpeechServices } from '@p01/speech';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { createFakeServices } from './helpers/fake-services';
import { FakeStt, deferred } from './helpers/fakes';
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

function delayProviderOpen() {
  const stt = new FakeStt();
  const entered = deferred<void>();
  const finish = deferred<void>();
  const openStream = stt.openStream.bind(stt);
  vi.spyOn(stt, 'openStream').mockImplementationOnce(async (options, handlers) => {
    const stream = await openStream(options, handlers);
    entered.resolve();
    await finish.promise;
    return stream;
  });
  return { stt, entered, finish };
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

  it('allows the served loopback origin when the backend chooses an ephemeral port', async () => {
    const running = await boot();
    await connect({ headers: { Origin: running.url } });
    await connect({ headers: { Origin: `http://localhost:${running.port}` } });
  });

  it('honours ALLOWED_ORIGINS from env', async () => {
    const running = await boot({ ALLOWED_ORIGINS: 'http://my.app' });
    expect(await TestClient.rejectedStatus(app!.url, { headers: { Origin: 'http://localhost:5173' } })).toBe(403);
    expect(await TestClient.rejectedStatus(running.url, { headers: { Origin: running.url } })).toBe(403);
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
  it('detaches and drains the provider if the socket closes during startup', async () => {
    const { stt, entered, finish } = delayProviderOpen();
    const running = await startTestApp({}, createFakeServices({ stt }));
    app = running;
    const c = await connect();
    c.send(startMessage());
    try {
      await entered.promise;
      c.close();
      await c.waitClosed();
      await vi.waitFor(() => expect(running.gateway.connectionCount).toBe(0));
    } finally {
      finish.resolve();
    }
    await vi.waitFor(() => expect(stt.current.ended).toBe(true));
    const id = stt.openOptions[0]!.clientReferenceId!;
    expect(running.context.sessions.get(id)?.state).toBe('detached');
    expect(c.ofType('session.started')).toHaveLength(0);
  });

  it('drains an admitted startup in order and rejects a new start once shutdown begins', async () => {
    const { stt, entered, finish } = delayProviderOpen();
    // Folder storage: the store is read after close(), which also closes the database.
    const running = await startTestApp({ STORAGE_BACKEND: 'files' }, createFakeServices({ stt }));
    app = running;
    const accepted = await connect();
    const rejected = await connect();
    accepted.send(startMessage());
    try {
      await entered.promise;
      void running.close();
      rejected.send(startMessage());
      expect(await rejected.waitFor('error')).toMatchObject({ fatal: true, error: { code: 'INVALID_STATE', retryable: true } });
      expect(stt.streams).toHaveLength(1);
      expect(accepted.ofType('session.ended')).toHaveLength(0);
    } finally {
      finish.resolve();
    }

    const started = await accepted.waitFor('session.started');
    expect(await accepted.waitFor('session.ended')).toMatchObject({ sessionId: started.sessionId, reason: 'server_shutdown' });
    expect((await accepted.waitClosed()).code).toBe(1001);
    expect(stt.current.ended).toBe(true);
    expect(await running.context.store.load(started.sessionId)).toMatchObject({ state: 'ended', endReason: 'server_shutdown' });
  });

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
      notesLanguages: ['tr'],
      audioSources: ['mic'],
      translatePartials: false,
      liveNotes: true,
    });
    expect(started.services.stt.mode).toBe('mock');
    expect(started.downloads).toEqual({
      markdown: `/api/sessions/${started.sessionId}/transcript?format=md`,
      text: `/api/sessions/${started.sessionId}/transcript?format=txt`,
      notes: `/api/sessions/${started.sessionId}/notes?format=md`,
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
    expect(err).toMatchObject({ fatal: true, error: { code: 'SESSION_LIMIT_REACHED', message: 'The server is busy. Try again in a few minutes.', retryable: true } });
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
    await vi.waitFor(() => expect(c.ofType('error')).toHaveLength(2), { timeout: 5000 });
    const errs = c.ofType('error');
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

describe('protocol negotiation (v2 and v3 per connection)', () => {
  const startV = (v: number) => startMessage({ protocolVersion: v });

  it('accepts version 2 and 3 for session.start', async () => {
    await boot();
    for (const v of [2, 3]) {
      const c = await connect();
      c.send(startV(v));
      expect(await c.waitFor('session.started')).toMatchObject({ sessionId: expect.any(String) });
    }
  });

  it.each([1, 4])('version %i is a fatal UNSUPPORTED_PROTOCOL_VERSION that closes the socket', async (v) => {
    await boot();
    const c = await connect();
    c.send(startV(v));
    expect(await c.waitFor('error')).toMatchObject({
      fatal: true,
      error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: expect.stringContaining('2 and 3') },
    });
    expect((await c.waitClosed()).code).toBe(1008);
    expect(c.ofType('session.started')).toHaveLength(0);
  });

  it('speakers.update reaches a v3 socket and is dropped for a v2 socket; every other message is unchanged', async () => {
    await boot();
    const v2 = await connect();
    const v3 = await connect();
    v2.send(startV(2));
    v3.send(startV(3));
    const s2 = await v2.waitFor('session.started');
    const s3 = await v3.waitFor('session.started');
    const update = {
      type: 'speakers.update' as const,
      sessionId: s2.sessionId,
      speakers: [{ id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: null, origin: 'diarization' as const, mergedInto: null }],
    };
    app!.context.sessions.get(s2.sessionId)!.send(update);
    app!.context.sessions.get(s3.sessionId)!.send({ ...update, sessionId: s3.sessionId });
    for (const c of [v2, v3]) {
      c.send({ type: 'ping', t: 7 });
      await c.waitFor('pong');
    }
    expect(v2.messages.some((m) => m.type === 'speakers.update')).toBe(false);
    expect(v2.rawFrames.join('')).not.toContain('speakers');
    expect(v3.ofType('speakers.update')).toEqual([{ ...update, sessionId: s3.sessionId }]);
  });

  it('a v2 socket never sees v3 keys in raw frames even when the session carries them', async () => {
    await boot({ DIARIZATION: 'true' });
    const v2 = await connect();
    v2.send(startV(2));
    const started = await v2.waitFor('session.started');
    v2.sendAudioMs(3000);
    await v2.waitFor('translation.final');
    const raw = v2.rawFrames.join('\n');
    expect(raw).not.toMatch(/speakerId|speakerIds|ownerSpeakerId|"diarization"|"speakers"/);
    expect(started.config).not.toHaveProperty('diarization');
  });

  it('the version belongs to the socket: a session started over v3 resumes over v2 and is projected as v2', async () => {
    await boot();
    const first = await connect();
    first.send(startV(3));
    const started = await first.waitFor('session.started');
    first.close();
    await first.waitClosed();
    await vi.waitFor(() => expect(app!.context.sessions.get(started.sessionId)!.state).toBe('detached'));

    const second = await connect();
    second.send({ type: 'session.resume', protocolVersion: 2, sessionId: started.sessionId, resumeToken: started.resumeToken });
    await second.waitFor('session.snapshot');
    app!.context.sessions.get(started.sessionId)!.send({ type: 'speakers.update', sessionId: started.sessionId, speakers: [] });
    second.send({ type: 'ping', t: 1 });
    await second.waitFor('pong');
    expect(second.ofType('speakers.update')).toHaveLength(0);
  });

  it('and the other way round: started over v2, resumed over v3', async () => {
    await boot();
    const first = await connect();
    first.send(startV(2));
    const started = await first.waitFor('session.started');
    first.close();
    await first.waitClosed();
    await vi.waitFor(() => expect(app!.context.sessions.get(started.sessionId)!.state).toBe('detached'));

    const second = await connect();
    second.send({ type: 'session.resume', protocolVersion: 3, sessionId: started.sessionId, resumeToken: started.resumeToken });
    await second.waitFor('session.snapshot');
    app!.context.sessions.get(started.sessionId)!.send({ type: 'speakers.update', sessionId: started.sessionId, speakers: [] });
    await second.waitFor('speakers.update');
  });

  it('a failed resume leaves the connection treated as v2 and unusable (fatal)', async () => {
    await boot();
    const c = await connect();
    c.send({ type: 'session.resume', protocolVersion: 3, sessionId: 'does-not-exist', resumeToken: 'x' });
    expect(await c.waitFor('error')).toMatchObject({ fatal: true, error: { code: 'SESSION_NOT_FOUND' } });
    await c.waitClosed();
  });

  it('config.diarization is accepted on v3 and a non-boolean is a non-fatal INVALID_MESSAGE', async () => {
    await boot();
    const bad = await connect();
    bad.send(startMessage({ protocolVersion: 3, config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], diarization: 'yes' } }));
    expect(await bad.waitFor('error')).toMatchObject({ fatal: false, error: { code: 'INVALID_MESSAGE' } });
    expect(bad.ws.readyState).toBe(bad.ws.OPEN);
    const ok = await connect();
    ok.send(startMessage({ protocolVersion: 3, config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], diarization: true } }));
    await ok.waitFor('session.started');
  });

  it('a second session.start over another version on a running connection stays INVALID_STATE', async () => {
    await boot();
    const c = await connect();
    c.send(startV(2));
    await c.waitFor('session.started');
    c.send(startV(3));
    expect(await c.waitFor('error')).toMatchObject({ fatal: false, error: { code: 'INVALID_STATE' } });
  });
});
