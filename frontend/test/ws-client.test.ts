import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerMessage } from '@p01/shared';
import { LATEST_PROTOCOL_VERSION } from '@p01/shared';
import {
  SessionClient,
  defaultWsUrl,
  parseServerMessage,
  type ClientErrorEvent,
  type ConnectionEvent,
  type ServerEvent,
} from '../src/net/ws-client';
import { FakeWebSocket } from './fake-websocket';
import { downloads, services, sessionConfig, speaker, startedMessage } from './fixtures';

const FRAME = new Uint8Array(3200); // 100 ms

function make(options: Partial<ConstructorParameters<typeof SessionClient>[0]> = {}) {
  const client = new SessionClient({
    url: 'ws://test/ws',
    createSocket: (url) => new FakeWebSocket(url),
    ...options,
  });
  const connection: ConnectionEvent[] = [];
  const errors: ClientErrorEvent[] = [];
  const gaps: number[] = [];
  const messages: ServerEvent[] = [];
  client.onConnection((e) => connection.push(e));
  client.onClientError((e) => errors.push(e));
  client.onAudioGap((e) => gaps.push(e.durationMs));
  client.onMessage((m) => messages.push(m));
  return { client, connection, errors, gaps, messages };
}

const startConfig = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  audioSources: ['mic'],
} as const;

function startAndReady(ctx = make()) {
  ctx.client.start({ ...startConfig, audioSources: ['mic'] });
  FakeWebSocket.last.open();
  FakeWebSocket.last.receive(startedMessage);
  return ctx;
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.reset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('parseServerMessage', () => {
  it('accepts known types and rejects garbage', () => {
    expect(parseServerMessage('{"type":"pong","t":1,"serverTime":2}')).toEqual({
      type: 'pong',
      t: 1,
      serverTime: 2,
    });
    expect(parseServerMessage('not json')).toBeNull();
    expect(parseServerMessage('{"type":"nope"}')).toBeNull();
    expect(parseServerMessage('{"foo":1}')).toBeNull();
    expect(parseServerMessage('[]')).toBeNull();
    expect(parseServerMessage(new ArrayBuffer(4))).toBeNull();
  });
});

describe('defaultWsUrl', () => {
  it('maps http(s) to ws(s)', () => {
    expect(defaultWsUrl({ protocol: 'http:', host: 'localhost:5173' })).toBe('ws://localhost:5173/ws');
    expect(defaultWsUrl({ protocol: 'https:', host: 'x.y' })).toBe('wss://x.y/ws');
  });
});

describe('SessionClient: start and dispatch', () => {
  it('sends session.start as the first message after open', () => {
    const { client, connection } = make();
    client.start({ ...startConfig, audioSources: ['mic', 'tab'] });
    expect(connection.map((c) => c.state)).toEqual(['connecting']);
    const ws = FakeWebSocket.last;
    expect(ws.url).toBe('ws://test/ws');
    expect(ws.binaryType).toBe('arraybuffer');
    ws.open();
    expect(connection.map((c) => c.state)).toEqual(['connecting', 'connected']);
    expect(ws.jsonSent[0]).toEqual({
      type: 'session.start',
      protocolVersion: LATEST_PROTOCOL_VERSION,
      config: { ...startConfig, audioSources: ['mic', 'tab'] },
      audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 },
    });
  });

  it('dispatches typed messages to generic and per-type listeners', () => {
    const { client, messages } = make();
    const finals: string[] = [];
    client.onMessage('transcript.final', (m) => finals.push(m.segment.id));
    client.start(startConfig as never);
    const ws = FakeWebSocket.last;
    ws.open();
    ws.receive(startedMessage);
    ws.receive({
      type: 'transcript.final',
      segment: {
        id: 'seg-000001',
        index: 0,
        text: 'Merhaba',
        language: 'tr',
        startMs: 0,
        endMs: 1000,
        source: 'mixed',
        translation: { status: 'pending', language: 'en', text: null },
        finalizedAt: '2026-11-20T14:00:01.000Z',
      },
    });
    expect(messages.map((m) => m.type)).toEqual(['session.started', 'transcript.final']);
    expect(finals).toEqual(['seg-000001']);
    expect(client.sessionId).toBe('s1');
  });

  it('ignores malformed and unknown frames', () => {
    const { client, messages } = make();
    client.start(startConfig as never);
    const ws = FakeWebSocket.last;
    ws.open();
    ws.receiveRaw('garbage');
    ws.receiveRaw(JSON.stringify({ type: 'something.else' }));
    ws.receiveRaw(new ArrayBuffer(8));
    expect(messages).toEqual([]);
  });

  it('unsubscribes listeners', () => {
    const { client } = make();
    const seen: string[] = [];
    const off = client.onMessage((m) => seen.push(m.type));
    client.start(startConfig as never);
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive({ type: 'pong', t: 0, serverTime: 0 });
    off();
    FakeWebSocket.last.receive({ type: 'pong', t: 0, serverTime: 0 });
    expect(seen).toEqual(['pong']);
  });

  it('reports CONNECTION_LOST (fatal) when the first connection fails', () => {
    const { client, errors, connection } = make();
    client.start(startConfig as never);
    FakeWebSocket.last.drop();
    expect(errors).toHaveLength(1);
    expect(errors[0]?.error.code).toBe('CONNECTION_LOST');
    expect(errors[0]?.fatal).toBe(true);
    expect(connection.at(-1)?.state).toBe('closed');
    expect(FakeWebSocket.instances).toHaveLength(1); // no silent retry of a start
  });
});

describe('SessionClient: audio', () => {
  it('buffers audio until the session is ready, then flushes in order', () => {
    const { client } = make();
    client.start(startConfig as never);
    const a = new Uint8Array(3200).fill(1);
    const b = new Uint8Array(3200).fill(2);
    client.sendAudio(a);
    FakeWebSocket.last.open();
    client.sendAudio(b);
    const ws = FakeWebSocket.last;
    expect(ws.binarySent).toHaveLength(0);
    ws.receive(startedMessage);
    expect(ws.binarySent.map((f) => f[0])).toEqual([1, 2]);
    client.sendAudio(FRAME);
    expect(ws.binarySent).toHaveLength(3);
  });

  it('accepts ArrayBuffer and typed-array views', () => {
    const { client } = startAndReady();
    const ws = FakeWebSocket.last;
    client.sendAudio(new Int16Array(1600).buffer);
    client.sendAudio(new Int16Array(1600));
    expect(ws.binarySent.map((f) => f.byteLength)).toEqual([3200, 3200]);
  });

  it('drops odd-length and empty frames', () => {
    const { client } = startAndReady();
    client.sendAudio(new Uint8Array(3));
    client.sendAudio(new Uint8Array(0));
    expect(FakeWebSocket.last.binarySent).toHaveLength(0);
  });

  it('keeps at most 10 s while offline, drops the oldest and reports a gap', () => {
    const { client, gaps } = make();
    client.start(startConfig as never);
    // 120 frames = 12 s offline, before the session is ready
    for (let i = 0; i < 120; i++) client.sendAudio(new Uint8Array(3200).fill(i % 250));
    const ws = FakeWebSocket.last;
    ws.open();
    ws.receive(startedMessage);
    expect(ws.binarySent).toHaveLength(100);
    expect(ws.binarySent[0]?.[0]).toBe(20); // frames 0..19 were dropped
    expect(gaps).toEqual([2000]);
  });

  it('does not report a gap when nothing was dropped', () => {
    const { client, gaps } = make();
    client.start(startConfig as never);
    for (let i = 0; i < 50; i++) client.sendAudio(FRAME);
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive(startedMessage);
    expect(gaps).toEqual([]);
  });

  it('stops accepting audio after end()', () => {
    const { client } = startAndReady();
    client.end();
    client.end();
    client.sendAudio(FRAME);
    const ws = FakeWebSocket.last;
    expect(ws.binarySent).toHaveLength(0);
    expect(ws.jsonSent.map((m) => m.type)).toEqual(['session.start', 'session.end']);
  });
});

describe('SessionClient: heartbeat and reconnect', () => {
  it('pings every 10 s and a pong keeps the connection alive', () => {
    const { client, connection } = startAndReady();
    const ws = FakeWebSocket.last;
    vi.advanceTimersByTime(10_000);
    const ping = ws.jsonSent.find((m) => m.type === 'ping');
    expect(ping).toBeDefined();
    ws.receive({ type: 'pong', t: ping?.t as number, serverTime: 1 });
    vi.advanceTimersByTime(4_999);
    vi.advanceTimersByTime(10_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(connection.at(-1)?.state).toBe('connected');
    expect(client.rttMs).not.toBeNull();
  });

  it('treats a missing pong within 5 s as a lost connection and reconnects with backoff', () => {
    const { connection } = startAndReady();
    const first = FakeWebSocket.last;
    vi.advanceTimersByTime(10_000); // ping sent
    vi.advanceTimersByTime(4_999);
    expect(connection.at(-1)?.state).toBe('connected');
    vi.advanceTimersByTime(1); // pong timeout
    expect(first.closedWith?.code).toBe(4000);
    expect(connection.at(-1)).toEqual({ state: 'reconnecting', attempt: 1 });
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(499);
    expect(FakeWebSocket.instances).toHaveLength(1);
    vi.advanceTimersByTime(1); // 500 ms backoff
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('backs off 0.5, 1, 2, 4, 8, 10, 10 s while reconnect attempts keep failing', () => {
    startAndReady();
    FakeWebSocket.last.drop();
    const delays: number[] = [];
    for (let i = 0; i < 7; i++) {
      const before = FakeWebSocket.instances.length;
      let waited = 0;
      while (FakeWebSocket.instances.length === before && waited < 20_000) {
        vi.advanceTimersByTime(100);
        waited += 100;
      }
      delays.push(waited);
      FakeWebSocket.last.drop(); // new attempt fails immediately
    }
    expect(delays).toEqual([500, 1000, 2000, 4000, 8000, 10_000, 10_000]);
  });

  it('resumes with the token and flushes buffered audio after the snapshot', () => {
    const { client, connection, gaps } = startAndReady();
    FakeWebSocket.last.drop();
    client.sendAudio(new Uint8Array(3200).fill(7)); // buffered while offline
    vi.advanceTimersByTime(500);
    const ws = FakeWebSocket.last;
    expect(FakeWebSocket.instances).toHaveLength(2);
    ws.open();
    expect(ws.jsonSent[0]).toEqual({
      type: 'session.resume',
      protocolVersion: LATEST_PROTOCOL_VERSION,
      sessionId: 's1',
      resumeToken: 'tok',
    });
    client.sendAudio(new Uint8Array(3200).fill(8));
    expect(ws.binarySent).toHaveLength(0); // not before the snapshot
    ws.receive({
      type: 'session.snapshot',
      sessionId: 's1',
      state: 'active',
      config: sessionConfig,
      startedAt: startedMessage.startedAt,
      segments: [],
      partial: null,
      notes: { variants: [] },
      liveNotes: null,
      finalNotes: [],
      services,
      downloads,
    });
    expect(ws.binarySent.map((f) => f[0])).toEqual([7, 8]);
    expect(gaps).toEqual([]);
    expect(connection.map((c) => c.state)).toContain('reconnecting');
    expect(connection.at(-1)?.state).toBe('connected');
  });

  it('reports a gap when the outage was longer than the audio buffer', () => {
    const { client, gaps } = startAndReady();
    FakeWebSocket.last.drop();
    for (let i = 0; i < 150; i++) client.sendAudio(FRAME); // 15 s
    vi.advanceTimersByTime(500);
    const ws = FakeWebSocket.last;
    ws.open();
    ws.receive({
      type: 'session.snapshot',
      sessionId: 's1',
      state: 'active',
      config: sessionConfig,
      startedAt: startedMessage.startedAt,
      segments: [],
      partial: null,
      notes: { variants: [] },
      liveNotes: null,
      finalNotes: [],
      services,
      downloads,
    });
    expect(gaps).toEqual([5000]);
    expect(ws.binarySent).toHaveLength(100);
  });

  it('gives up after the resume grace period and raises CONNECTION_LOST', () => {
    const { errors, connection } = startAndReady(make({ resumeGraceMs: 5_000 }));
    FakeWebSocket.last.drop();
    // attempts at +0.5 s, +1.5 s, +3.5 s; the next backoff (4 s) would exceed the 5 s grace
    for (let i = 0; i < 3; i++) {
      vi.advanceTimersByTime(10_000);
      if (FakeWebSocket.instances.length > i + 1) FakeWebSocket.last.drop();
    }
    vi.advanceTimersByTime(60_000);
    expect(errors.map((e) => e.error.code)).toEqual(['CONNECTION_LOST']);
    expect(errors[0]?.fatal).toBe(true);
    expect(connection.at(-1)?.state).toBe('closed');
  });

  it('does not reconnect after a fatal server error', () => {
    const { errors } = startAndReady();
    const ws = FakeWebSocket.last;
    ws.receive({
      type: 'error',
      fatal: true,
      error: { code: 'SESSION_NOT_FOUND', message: 'gone', retryable: false },
    });
    ws.drop(1008);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('does not reconnect once the session ended', () => {
    const { connection } = startAndReady();
    const ws = FakeWebSocket.last;
    ws.receive({
      type: 'session.ended',
      sessionId: 's1',
      endedAt: 'x',
      durationMs: 1,
      segmentCount: 0,
      reason: 'user',
      downloads,
      notes: { variants: [{ language: 'tr', origin: 'generated', status: 'pending', error: null }] },
    });
    ws.drop();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(connection.at(-1)?.state).toBe('closed');
  });

  it('ignores events of stale sockets', () => {
    const { messages } = startAndReady();
    const first = FakeWebSocket.last;
    first.drop();
    vi.advanceTimersByTime(500);
    const count = messages.length;
    first.receive({ type: 'pong', t: 0, serverTime: 0 });
    first.drop();
    expect(messages).toHaveLength(count);
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(2);
  });

  it('close() stops everything', () => {
    const { client, connection } = startAndReady();
    client.close();
    vi.advanceTimersByTime(60_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(connection.at(-1)?.state).toBe('closed');
  });
});

describe('SessionClient: commands', () => {
  it('sends translation.retry', () => {
    const { client } = startAndReady();
    expect(client.retryTranslation('seg-000003')).toBe(true);
    expect(FakeWebSocket.last.jsonSent.at(-1)).toEqual({
      type: 'translation.retry',
      segmentId: 'seg-000003',
    });
  });

  it('returns false for retry when offline', () => {
    const { client } = startAndReady();
    FakeWebSocket.last.drop();
    expect(client.retryTranslation('seg-000003')).toBe(false);
  });

  it('sends session.end after resume if Stop was pressed while offline', () => {
    const { client } = startAndReady();
    FakeWebSocket.last.drop();
    client.end();
    vi.advanceTimersByTime(500);
    const ws = FakeWebSocket.last;
    ws.open();
    expect(ws.jsonSent.map((m) => m.type)).toEqual(['session.resume']);
    ws.receive({
      type: 'session.snapshot',
      sessionId: 's1',
      state: 'active',
      config: sessionConfig,
      startedAt: startedMessage.startedAt,
      segments: [],
      partial: null,
      notes: { variants: [] },
      liveNotes: null,
      finalNotes: [],
      services,
      downloads,
    });
    expect(ws.jsonSent.map((m) => m.type)).toEqual(['session.resume', 'session.end']);
  });

  it('throws when started twice', () => {
    const { client } = make();
    client.start(startConfig as never);
    expect(() => client.start(startConfig as never)).toThrow();
  });
});

describe('SessionClient: protocol v3 negotiation', () => {
  const unsupported = {
    type: 'error',
    error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: 'server speaks 2', retryable: false },
    fatal: true,
  } as const;

  it('asks for v3 by default and keeps it when the server accepts', () => {
    const ctx = make();
    startAndReady(ctx);
    expect(FakeWebSocket.last.jsonSent[0]?.protocolVersion).toBe(3);
    expect(ctx.client.protocolVersion).toBe(3);
  });

  it('asks for v2 only when told to (server config says it is v2-only)', () => {
    const ctx = make({ protocolVersion: 2 });
    startAndReady(ctx);
    expect(FakeWebSocket.last.jsonSent[0]?.protocolVersion).toBe(2);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('falls back to v2 on a fresh socket when a v2-only server refuses v3, without showing the refusal', () => {
    const ctx = make();
    ctx.client.start(startConfig as never);
    const first = FakeWebSocket.last;
    first.open();
    first.receive(unsupported);

    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(first.closedWith).not.toBeNull();
    const second = FakeWebSocket.last;
    expect(second).not.toBe(first);
    second.open();
    expect(second.jsonSent[0]).toMatchObject({ type: 'session.start', protocolVersion: 2, config: startConfig });
    second.receive(startedMessage);

    expect(ctx.client.protocolVersion).toBe(2);
    expect(ctx.client.sessionId).toBe('s1');
    expect(ctx.messages.map((m) => m.type)).toEqual(['session.started']); // the refusal never reached listeners
    expect(ctx.errors).toEqual([]);
    expect(ctx.connection.map((c) => c.state)).not.toContain('closed');
  });

  it('audio buffered before the session was ready reaches the v2 socket after the fallback', () => {
    const ctx = make();
    ctx.client.start(startConfig as never);
    const first = FakeWebSocket.last;
    for (let i = 0; i < 4; i++) ctx.client.sendAudio(FRAME); // not ready yet: buffered
    first.open();
    first.receive(unsupported);
    const second = FakeWebSocket.last;
    expect(second).not.toBe(first);
    second.open();
    second.receive(startedMessage);
    expect(first.binarySent).toHaveLength(0);
    expect(second.binarySent).toHaveLength(4); // nothing lost
    ctx.client.sendAudio(FRAME);
    expect(second.binarySent).toHaveLength(5);
  });

  it('tries v2 only once: a refusal of v2 is a normal fatal error', () => {
    const ctx = make();
    ctx.client.start(startConfig as never);
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive(unsupported);
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive(unsupported);
    expect(FakeWebSocket.instances).toHaveLength(2);
    expect(ctx.messages.map((m) => m.type)).toEqual(['error']);
  });

  it('other fatal errors do not trigger a fallback', () => {
    const ctx = make();
    ctx.client.start(startConfig as never);
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive({
      type: 'error',
      error: { code: 'SESSION_LIMIT_REACHED', message: 'full', retryable: true },
      fatal: true,
    });
    expect(FakeWebSocket.instances).toHaveLength(1);
    expect(ctx.messages).toHaveLength(1);
  });

  it('resumes with the version the session negotiated', () => {
    const ctx = make();
    ctx.client.start(startConfig as never);
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive(unsupported);
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive(startedMessage);
    FakeWebSocket.last.drop();
    vi.advanceTimersByTime(500);
    FakeWebSocket.last.open();
    expect(FakeWebSocket.last.jsonSent[0]).toMatchObject({ type: 'session.resume', protocolVersion: 2 });
  });

  it('a v3 resume that is refused falls back too and the session carries on', () => {
    const ctx = startAndReady();
    FakeWebSocket.last.drop();
    vi.advanceTimersByTime(500);
    FakeWebSocket.last.open();
    expect(FakeWebSocket.last.jsonSent[0]).toMatchObject({ type: 'session.resume', protocolVersion: 3 });
    FakeWebSocket.last.receive(unsupported);
    FakeWebSocket.last.open();
    expect(FakeWebSocket.last.jsonSent[0]).toMatchObject({
      type: 'session.resume',
      protocolVersion: 2,
      sessionId: 's1',
      resumeToken: 'tok',
    });
    expect(ctx.errors).toEqual([]);
  });

  it('parses speakers.update and hands it to typed listeners', () => {
    const ctx = startAndReady();
    const seen: string[][] = [];
    ctx.client.onMessage('speakers.update', (m) => seen.push(m.speakers.map((s) => s.id)));
    FakeWebSocket.last.receive({ type: 'speakers.update', sessionId: 's1', speakers: [speaker(1), speaker(2)] });
    expect(seen).toEqual([['spk-1', 'spk-2']]);
    expect(ctx.messages.at(-1)?.type).toBe('speakers.update');
  });
});

describe('SessionClient: audio.levels', () => {
  const levels = (mic: number, tab = -100) => ({ mic, tab });
  const levelMessages = (ws: FakeWebSocket) => ws.jsonSent.filter((m) => m.type === 'audio.levels');

  function ready(options: Partial<ConstructorParameters<typeof SessionClient>[0]> = {}) {
    return startAndReady(make(options));
  }

  it('sends one batch per 10 frames (about once a second) with the timeline start', () => {
    const { client } = ready();
    const ws = FakeWebSocket.last;
    for (let i = 0; i < 9; i++) client.sendAudio(FRAME, levels(-30 - i));
    expect(levelMessages(ws)).toHaveLength(0);
    client.sendAudio(FRAME, levels(-39));
    expect(levelMessages(ws)).toEqual([
      {
        type: 'audio.levels',
        fromMs: 0,
        frameMs: 100,
        mic: [-30, -31, -32, -33, -34, -35, -36, -37, -38, -39],
        tab: Array(10).fill(-100),
      },
    ]);
    for (let i = 0; i < 10; i++) client.sendAudio(FRAME, levels(-20));
    expect(levelMessages(ws)).toHaveLength(2);
    expect(levelMessages(ws)[1]?.fromMs).toBe(1000); // 10 frames of 100 ms were sent before it
  });

  it('keeps integers in [-100, 0]', () => {
    const { client } = ready();
    const ws = FakeWebSocket.last;
    const raw = [12.4, -0.4, -33.6, -250, Number.NaN, -100, 0, -50.5, Number.POSITIVE_INFINITY, -1.2];
    for (const value of raw) client.sendAudio(FRAME, { mic: value, tab: value });
    const message = levelMessages(ws)[0] as { mic: number[]; tab: number[] };
    expect(message.mic).toEqual([0, 0, -34, -100, -100, -100, 0, -50, -100, -1]);
    for (const value of [...message.mic, ...message.tab]) {
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(-100);
      expect(value).toBeLessThanOrEqual(0);
    }
    expect(message.mic).toHaveLength(message.tab.length);
  });

  it('sends nothing on a v2 connection (asked for v2)', () => {
    const { client } = ready({ protocolVersion: 2 });
    for (let i = 0; i < 30; i++) client.sendAudio(FRAME, levels(-30));
    expect(levelMessages(FakeWebSocket.last)).toHaveLength(0);
    expect(FakeWebSocket.last.binarySent).toHaveLength(30); // audio still flows
  });

  it('sends nothing after falling back to v2', () => {
    const ctx = make();
    ctx.client.start(startConfig as never);
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive({
      type: 'error',
      error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: 'v2 only', retryable: false },
      fatal: true,
    });
    FakeWebSocket.last.open();
    FakeWebSocket.last.receive(startedMessage);
    for (let i = 0; i < 20; i++) ctx.client.sendAudio(FRAME, levels(-30));
    expect(levelMessages(FakeWebSocket.last)).toHaveLength(0);
  });

  it('a frame without levels resets the open batch, so a batch never spans a gap', () => {
    const { client } = ready();
    const ws = FakeWebSocket.last;
    for (let i = 0; i < 5; i++) client.sendAudio(FRAME, levels(-20));
    client.sendAudio(FRAME); // no levels: the run of consecutive frames is broken
    for (let i = 0; i < 9; i++) client.sendAudio(FRAME, levels(-20));
    expect(levelMessages(ws)).toHaveLength(0);
    client.sendAudio(FRAME, levels(-20));
    const messages = levelMessages(ws);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.fromMs).toBe(600); // starts after the frame without levels
    expect((messages[0]?.mic as number[]).length).toBe(10);
  });

  it('audio still queued in a dying socket is not counted: fromMs follows what the server received', () => {
    const { client } = ready();
    const first = FakeWebSocket.last;
    for (let i = 0; i < 12; i++) client.sendAudio(FRAME, levels(-20)); // 1 batch sent, 2 frames in the open batch
    // the last 3 frames (9600 bytes) never left the machine
    first.bufferedAmount = 3 * FRAME.byteLength;
    first.drop();
    vi.advanceTimersByTime(500);
    const resumed = FakeWebSocket.last;
    resumed.open();
    resumed.receive({
      type: 'session.snapshot',
      sessionId: 's1',
      state: 'active',
      config: sessionConfig,
      startedAt: startedMessage.startedAt,
      services,
      downloads,
      segments: [],
      partial: null,
      notes: { variants: [] },
      liveNotes: null,
      finalNotes: [],
    } as never);
    for (let i = 0; i < 10; i++) client.sendAudio(FRAME, levels(-25));
    const messages = levelMessages(resumed);
    expect(messages).toHaveLength(1);
    const receivedByServer = (12 - 3) * FRAME.byteLength;
    expect(messages[0]?.fromMs).toBe(receivedByServer / 32); // 900, not 1200
  });

  it('frames without levels (or buffered ones) never produce a message, and the timeline only counts sent audio', () => {
    const { client } = ready();
    const ws = FakeWebSocket.last;
    for (let i = 0; i < 5; i++) client.sendAudio(FRAME); // no levels reported
    ws.drop();
    for (let i = 0; i < 3; i++) client.sendAudio(FRAME, levels(-20)); // buffered while offline: not counted yet
    vi.advanceTimersByTime(500);
    const resumed = FakeWebSocket.last;
    resumed.open();
    resumed.receive({
      type: 'session.snapshot',
      sessionId: 's1',
      state: 'active',
      config: sessionConfig,
      startedAt: startedMessage.startedAt,
      services,
      downloads,
      segments: [],
      partial: null,
      notes: { variants: [] },
      liveNotes: null,
      finalNotes: [],
    } as never);
    expect(resumed.binarySent).toHaveLength(3); // flushed
    for (let i = 0; i < 10; i++) client.sendAudio(FRAME, levels(-25));
    const messages = levelMessages(resumed);
    expect(messages).toHaveLength(1);
    expect(messages[0]?.fromMs).toBe(800); // 5 sent before the drop + 3 flushed = 8 frames
  });

  it('stops sending levels (and hides the answer) when the server does not know the hint', () => {
    const ctx = ready();
    const ws = FakeWebSocket.last;
    for (let i = 0; i < 10; i++) ctx.client.sendAudio(FRAME, levels(-30));
    expect(levelMessages(ws)).toHaveLength(1);
    ws.receive({
      type: 'error',
      error: { code: 'INVALID_MESSAGE', message: 'Unknown message type.', retryable: false },
      fatal: false,
    });
    expect(ctx.messages.filter((m) => m.type === 'error')).toEqual([]);
    for (let i = 0; i < 30; i++) ctx.client.sendAudio(FRAME, levels(-30));
    expect(levelMessages(ws)).toHaveLength(1);
    expect(ws.binarySent).toHaveLength(40); // audio is unaffected
  });

  it('other INVALID_MESSAGE answers are passed on and do not stop the hint', () => {
    const ctx = ready();
    const ws = FakeWebSocket.last;
    for (let i = 0; i < 10; i++) ctx.client.sendAudio(FRAME, levels(-30));
    ws.receive({
      type: 'error',
      error: { code: 'INVALID_MESSAGE', message: 'fromMs goes back in time.', retryable: false },
      fatal: false,
    });
    expect(ctx.messages.filter((m) => m.type === 'error')).toHaveLength(1);
    for (let i = 0; i < 10; i++) ctx.client.sendAudio(FRAME, levels(-30));
    expect(levelMessages(ws)).toHaveLength(2);
  });

  it('does not send a batch that is only partly sent', () => {
    const { client } = ready();
    const ws = FakeWebSocket.last;
    for (let i = 0; i < 6; i++) client.sendAudio(FRAME, levels(-20));
    ws.drop();
    client.sendAudio(FRAME, levels(-20)); // buffered: the open batch is dropped
    vi.advanceTimersByTime(500);
    expect(levelMessages(ws)).toHaveLength(0);
  });
});
