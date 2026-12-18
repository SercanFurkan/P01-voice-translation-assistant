import { describe, expect, it } from 'vitest';
import type { ServerMessageV3 as ServerMessage } from '@p01/shared';
import { LiveConnection, MAX_BUFFERED_FRAMES, type ConnectionPhase } from '../src/offscreen/live-connection';
import { FakeSocket, FakeTimers } from './fakes';

const flush = () => new Promise<void>((r) => setTimeout(r, 0));

function setup(probeServer?: () => Promise<boolean>) {
  const sockets: FakeSocket[] = [];
  const timers = new FakeTimers();
  const phases: ConnectionPhase[] = [];
  const messages: ServerMessage[] = [];
  const dropped: number[] = [];
  const failures: string[] = [];
  const conn = new LiveConnection({
    url: 'ws://127.0.0.1:8787/ws',
    token: 'tok-abc',
    config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['tab'] },
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    onMessage: (m) => messages.push(m),
    onPhase: (p) => phases.push(p),
    onDropped: (n) => dropped.push(n),
    onFailure: (_c, t) => failures.push(t),
    ...(probeServer ? { probeServer } : {}),
    timers,
  });
  return { conn, sockets, timers, phases, messages, dropped, failures };
}

const started = { type: 'session.started', sessionId: 'sess-1', resumeToken: 'rt-1', config: {}, startedAt: '', services: {}, downloads: {} };
const frame = () => new Uint8Array(3200).buffer;

describe('LiveConnection', () => {
  it('sends auth first, then session.start, then binary frames; never puts the token in the URL', () => {
    const { conn, sockets } = setup();
    conn.connect();
    const s = sockets[0]!;
    expect(s.url).toBe('ws://127.0.0.1:8787/ws');
    expect(s.url).not.toContain('tok-abc');
    conn.sendAudio(frame()); // before the socket opens: buffered
    s.open();
    expect(s.texts().map((m) => m.type)).toEqual(['auth', 'session.start']);
    expect(s.texts()[0]).toEqual({ type: 'auth', token: 'tok-abc' });
    expect(s.texts()[1]).toMatchObject({ protocolVersion: 3, audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 } });
    expect(s.binaries()).toHaveLength(0);
    s.receive(started);
    expect(s.binaries()).toHaveLength(1); // buffered frame flushed after session.started
    conn.sendAudio(frame());
    expect(s.binaries()).toHaveLength(2);
    expect(s.binaryType).toBe('arraybuffer');
  });

  it('pings every 10 s', () => {
    const { conn, sockets, timers } = setup();
    conn.connect();
    sockets[0]!.open();
    timers.advance(20_000);
    expect(sockets[0]!.texts().filter((m) => m.type === 'ping')).toHaveLength(2);
  });

  it('reconnects with backoff, resumes the session and replays the offline buffer', () => {
    const { conn, sockets, timers, phases } = setup();
    conn.connect();
    sockets[0]!.open();
    sockets[0]!.receive(started);
    sockets[0]!.drop();
    expect(phases).toContain('reconnecting');
    conn.sendAudio(frame());
    conn.sendAudio(frame());
    timers.advance(500);
    const s2 = sockets[1]!;
    s2.open();
    expect(s2.texts().map((m) => m.type)).toEqual(['auth', 'session.resume']);
    expect(s2.texts()[1]).toEqual({ type: 'session.resume', protocolVersion: 3, sessionId: 'sess-1', resumeToken: 'rt-1' });
    s2.receive({ type: 'session.snapshot', sessionId: 'sess-1', state: 'active', config: {}, startedAt: '', segments: [], partial: null, notes: { variants: [] }, liveNotes: null, finalNotes: [], services: {}, downloads: {} });
    expect(s2.binaries()).toHaveLength(2);
    expect(phases[phases.length - 1]).toBe('live');
  });

  it('keeps at most 10 s of audio while offline and reports drops', () => {
    const { conn, sockets, dropped } = setup();
    conn.connect();
    sockets[0]!.open();
    sockets[0]!.receive(started);
    sockets[0]!.drop();
    for (let i = 0; i < MAX_BUFFERED_FRAMES + 5; i++) conn.sendAudio(frame());
    expect(conn.bufferedFrames).toBe(MAX_BUFFERED_FRAMES);
    expect(dropped.reduce((a, b) => a + b, 0)).toBe(5);
  });

  it('end sends session.end once; no reconnect after session.ended', () => {
    const { conn, sockets, timers, phases } = setup();
    conn.connect();
    sockets[0]!.open();
    sockets[0]!.receive(started);
    conn.end();
    conn.end();
    expect(sockets[0]!.texts().filter((m) => m.type === 'session.end')).toHaveLength(1);
    conn.sendAudio(frame());
    expect(sockets[0]!.binaries()).toHaveLength(0);
    sockets[0]!.receive({ type: 'session.ended', sessionId: 'sess-1', endedAt: '', durationMs: 1, segmentCount: 0, reason: 'user', downloads: {}, notes: { variants: [] } });
    sockets[0]!.drop();
    timers.advance(60_000);
    expect(sockets).toHaveLength(1);
    expect(phases).toEqual(['live', 'ending', 'ended']);
  });

  it('a fatal error (e.g. TOKEN_EXPIRED) fails without reconnecting', () => {
    const { conn, sockets, timers, phases } = setup();
    conn.connect();
    sockets[0]!.open();
    sockets[0]!.receive({ type: 'error', fatal: true, error: { code: 'TOKEN_EXPIRED', message: 'expired', retryable: false } });
    sockets[0]!.drop();
    timers.advance(60_000);
    expect(sockets).toHaveLength(1);
    expect(phases).toEqual(['failed']);
  });

  it('a socket that closes before the session started fails (nothing to resume) with a reason text', async () => {
    const { conn, sockets, phases, failures } = setup();
    conn.connect();
    sockets[0]!.drop();
    await flush();
    expect(phases).toEqual(['failed']);
    expect(failures).toHaveLength(1);
    expect(failures[0]).toContain('ALLOWED_ORIGINS');
  });

  it('a refused upgrade with the server reachable names the origin; unreachable names the server', async () => {
    const up = setup(async () => true);
    up.conn.connect();
    up.sockets[0]!.drop();
    await flush();
    expect(up.failures[0]).toContain('chrome-extension://ipamjgmklnicjihomadkbgkhpfbbmipj');
    expect(up.failures[0]).toContain('kabul etmedi');

    const down = setup(async () => false);
    down.conn.connect();
    down.sockets[0]!.drop();
    await flush();
    expect(down.failures[0]).toContain('start.cmd');
    expect(down.failures[0]).not.toContain('ALLOWED_ORIGINS');
    expect(down.phases).toEqual(['failed']);
  });

  it('gives up after the resume grace', () => {
    const { conn, sockets, timers, phases } = setup();
    conn.connect();
    sockets[0]!.open();
    sockets[0]!.receive(started);
    for (let i = 0; i < 30 && phases[phases.length - 1] !== 'failed'; i++) {
      sockets[sockets.length - 1]!.drop();
      timers.advance(10_000);
    }
    expect(phases[phases.length - 1]).toBe('failed');
  });

  it('falls back to v2 on UNSUPPORTED_PROTOCOL_VERSION without surfacing the error', () => {
    const { conn, sockets, messages, phases } = setup();
    conn.connect();
    sockets[0]!.open();
    sockets[0]!.receive({ type: 'error', fatal: true, error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: 'v2 only', retryable: false } });
    expect(sockets).toHaveLength(2);
    expect(messages).toEqual([]);
    expect(phases).not.toContain('failed');
    sockets[1]!.open();
    expect(sockets[1]!.texts()[1]).toMatchObject({ type: 'session.start', protocolVersion: 2 });
    sockets[1]!.receive(started);
    expect(conn.currentPhase).toBe('live');
  });

  it('resume after a drop speaks v3, and a v2 fallback applies to resume too', () => {
    const { conn, sockets, timers } = setup();
    conn.connect();
    sockets[0]!.open();
    sockets[0]!.receive(started);
    sockets[0]!.drop();
    timers.advance(500);
    sockets[1]!.open();
    expect(sockets[1]!.texts()[1]).toMatchObject({ type: 'session.resume', protocolVersion: 3, sessionId: 'sess-1' });
    sockets[1]!.receive({ type: 'error', fatal: true, error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: 'x', retryable: false } });
    sockets[2]!.open();
    expect(sockets[2]!.texts()[1]).toMatchObject({ type: 'session.resume', protocolVersion: 2 });
  });
});
