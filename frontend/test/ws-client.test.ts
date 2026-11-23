import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerMessage } from '@p01/shared';
import { PROTOCOL_VERSION } from '@p01/shared';
import {
  SessionClient,
  defaultWsUrl,
  parseServerMessage,
  type ClientErrorEvent,
  type ConnectionEvent,
} from '../src/net/ws-client';
import { FakeWebSocket } from './fake-websocket';
import { downloads, services, sessionConfig, startedMessage } from './fixtures';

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
  const messages: ServerMessage[] = [];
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
      protocolVersion: PROTOCOL_VERSION,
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
      protocolVersion: PROTOCOL_VERSION,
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
