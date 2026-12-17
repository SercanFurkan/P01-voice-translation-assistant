import { describe, expect, it } from 'vitest';
import { platformSpeakersEnabled } from '../src/config';
import {
  MAX_EDGES_PER_MESSAGE,
  MAX_NAME_LENGTH,
  MAX_PARTICIPANTS,
  type MeetClientMessage,
  type MeetParticipant,
} from '../src/meet/contract';
import { MeetSignalForwarder, sanitizeRoster } from '../src/offscreen/meet-signals';
import { SessionTimeline } from '../src/offscreen/timeline';
import { CallLog, FakeSocket, FakeTimers, fakeAudio } from './fakes';
import { MeetingRunner } from '../src/offscreen/runner';
import { LiveConnection } from '../src/offscreen/live-connection';
import type { CaptureOptions } from '../src/messages';

const ROSTER: MeetParticipant[] = [
  { pid: 'p1', name: 'Ada Example', isSelf: false },
  { pid: 'p2', name: 'Bora Example', isSelf: false },
  { pid: 'me', name: 'You', isSelf: true },
];

function setup(opts: { online?: boolean; transportOk?: () => boolean } = {}) {
  const timers = new FakeTimers();
  const timeline = new SessionTimeline();
  // 10 frames, the last one finished "now": timeline(now) = 1000 ms.
  for (let i = 10; i >= 1; i--) timeline.onFrame(timers.now() - (i - 1) * 100);
  const sent: MeetClientMessage[] = [];
  const logs: string[] = [];
  const f = new MeetSignalForwarder({
    timeline,
    timers,
    send: (m) => {
      if (opts.transportOk && !opts.transportOk()) return false;
      sent.push(m);
      return true;
    },
    log: (l) => logs.push(l),
  });
  if (opts.online !== false) f.onOnline();
  return { f, timers, timeline, sent, logs, wall: (ms: number) => timers.now() + ms };
}

const speakingEvents = (sent: MeetClientMessage[]) => sent.flatMap((m) => (m.type === 'meeting.speaking' ? m.events : []));

describe('MeetSignalForwarder: the server gate', () => {
  it('gate unknown: nothing is sent (signals wait); gate true: roster first, then edges, on the session timeline', () => {
    const { f, timers, sent, wall } = setup();
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: wall(-300) }] });
    timers.advance(2000);
    expect(sent).toEqual([]);
    f.setGate(true);
    timers.advance(600);
    expect(sent[0]).toMatchObject({ type: 'meeting.participants', platform: 'meet', at: 1000 });
    expect(sent[1]).toEqual({ type: 'meeting.speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: 700 }] });
  });

  it('gate closed (server does not advertise platformSpeakers): nothing is ever sent, nothing is kept', () => {
    const { f, timers, sent, wall } = setup();
    f.setGate(false);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: wall(0) }] });
    timers.advance(5000);
    f.onOffline();
    f.onOnline();
    f.stop();
    expect(sent).toEqual([]);
  });

  it('platformSpeakersEnabled is strictly `=== true`', () => {
    expect(platformSpeakersEnabled({ features: { platformSpeakers: true } })).toBe(true);
    for (const bad of [null, undefined, {}, { features: {} }, { features: { platformSpeakers: 'true' } }, { features: { platformSpeakers: 1 } }, 'x', []]) {
      expect(platformSpeakersEnabled(bad)).toBe(false);
    }
  });
});

describe('MeetSignalForwarder: batching and limits', () => {
  it('edges are batched: nothing before 500 ms, then one message; at most 100 events per message', () => {
    const { f, timers, sent, wall } = setup();
    f.setGate(true);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(-2000), participants: ROSTER });
    timers.advance(10); // roster goes out at once
    expect(sent.map((m) => m.type)).toEqual(['meeting.participants']);
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: wall(0) }] });
    timers.advance(400);
    expect(sent).toHaveLength(1);
    timers.advance(150);
    expect(sent).toHaveLength(2);
    // Alternate p1 on/off 250 times: each flips the model, so each is an edge.
    const flips = Array.from({ length: 250 }, (_, i) => ({ pid: 'p1', speaking: i % 2 === 1, at: wall(i + 1) }));
    f.handle({ kind: 'speaking', platform: 'meet', events: flips.slice(0, 100) });
    f.handle({ kind: 'speaking', platform: 'meet', events: flips.slice(100, 200) });
    f.handle({ kind: 'speaking', platform: 'meet', events: flips.slice(200) });
    timers.advance(600);
    const speaking = sent.filter((m) => m.type === 'meeting.speaking');
    expect(speaking.length).toBeGreaterThan(2);
    for (const m of speaking) expect(m.type === 'meeting.speaking' && m.events.length).toBeLessThanOrEqual(MAX_EDGES_PER_MESSAGE);
    expect(speakingEvents(sent).length).toBe(251);
  });

  it('roster: ≤ 50 people, names trimmed to 80 and cleaned, duplicates and empty names dropped, self first', () => {
    const { f, timers, sent, wall } = setup();
    f.setGate(true);
    const big = Array.from({ length: 70 }, (_, i) => ({ pid: `p${i}`, name: `Person ${i}`, isSelf: i === 69 }));
    big.push({ pid: 'p0', name: 'Dup', isSelf: false }, { pid: 'x', name: '‮​', isSelf: false });
    big.push({ pid: 'long', name: 'N'.repeat(200) + '\u0007', isSelf: false });
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: big });
    timers.advance(10);
    const msg = sent[0]!;
    expect(msg.type).toBe('meeting.participants');
    if (msg.type !== 'meeting.participants') return;
    expect(msg.participants).toHaveLength(MAX_PARTICIPANTS);
    expect(msg.participants[0]).toMatchObject({ pid: 'p69', isSelf: true });
    expect(msg.participants.filter((p) => p.pid === 'p0')).toHaveLength(1);
    expect(msg.participants.find((p) => p.name === 'Dup')).toBeUndefined();
    expect(sanitizeRoster([{ pid: 'long', name: 'N'.repeat(200) + '\u0007', isSelf: false }])![0]!.name).toHaveLength(MAX_NAME_LENGTH);
  });

  it('garbage from the content script is ignored', () => {
    const { f, timers, sent, wall } = setup();
    f.setGate(true);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: 'nope' as never });
    f.handle({ kind: 'participants', platform: 'meet', at: Number.NaN, participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: 'nope' as never });
    f.handle({ kind: 'speaking', platform: 'meet', events: [null, { pid: '', speaking: true, at: 1 }, { pid: 'p1', speaking: 'yes', at: 1 }, { pid: 'p1', speaking: true, at: Number.NaN }] as never });
    timers.advance(2000);
    expect(sent).toEqual([]);
  });

  it('an edge for someone who is not in the roster is never sent', () => {
    const { f, timers, sent, wall } = setup();
    f.setGate(true);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'stranger', speaking: true, at: wall(0) }] });
    timers.advance(2000);
    expect(speakingEvents(sent)).toEqual([]);
    // ... but once the roster has them, the running state is applied.
    f.handle({ kind: 'participants', platform: 'meet', at: wall(2000), participants: [...ROSTER, { pid: 'stranger', name: 'Cem Example', isSelf: false }] });
    timers.advance(2000);
    expect(speakingEvents(sent)).toEqual([{ pid: 'stranger', speaking: true, at: expect.any(Number) }]);
  });
});

describe('MeetSignalForwarder: open intervals', () => {
  it('stop() closes every open interval before it is silent', () => {
    const { f, timers, sent, wall } = setup();
    f.setGate(true);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: wall(0) }, { pid: 'p2', speaking: true, at: wall(0) }] });
    timers.advance(600);
    timers.advance(300);
    f.stop();
    const edges = speakingEvents(sent);
    expect(edges.filter((e) => !e.speaking).map((e) => e.pid).sort()).toEqual(['p1', 'p2']);
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: wall(5000) }] });
    timers.advance(5000);
    expect(speakingEvents(sent)).toHaveLength(edges.length); // ignored after stop
  });

  it('disconnect closes open intervals; reconnect re-sends the roster and re-opens who still speaks', () => {
    const { f, timers, sent, wall } = setup();
    f.setGate(true);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: wall(0) }] });
    timers.advance(1000);
    sent.length = 0;
    f.onOffline();
    timers.advance(3000);
    expect(sent).toEqual([]); // offline: queued
    f.onOnline();
    timers.advance(600);
    expect(sent.map((m) => m.type)).toEqual(['meeting.participants', 'meeting.speaking']);
    const events = speakingEvents(sent);
    expect(events.map((e) => [e.pid, e.speaking])).toEqual([['p1', false], ['p1', true]]);
    expect(events[0]!.at).toBeLessThanOrEqual(events[1]!.at);
  });

  it('a transport that refuses (offline, v2) keeps the queue for the next try', () => {
    let ok = false;
    const { f, timers, sent, wall } = setup({ transportOk: () => ok });
    f.setGate(true);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p2', speaking: true, at: wall(0) }] });
    timers.advance(3000);
    expect(sent).toEqual([]);
    ok = true;
    f.onOnline();
    timers.advance(1000);
    expect(sent.map((m) => m.type)).toEqual(['meeting.participants', 'meeting.speaking']);
  });

  it('edge times per person never go backwards after conversion', () => {
    const { f, timers, sent, wall } = setup();
    f.setGate(true);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: wall(-100) }, { pid: 'p1', speaking: false, at: wall(-400) }] });
    timers.advance(1000);
    const [a, b] = speakingEvents(sent);
    expect(b!.at).toBeGreaterThanOrEqual(a!.at);
  });

  it('waits for the first audio frame: no timeline, no message', () => {
    const timers = new FakeTimers();
    const sent: MeetClientMessage[] = [];
    const f = new MeetSignalForwarder({ timeline: new SessionTimeline(), timers, send: (m) => (sent.push(m), true) });
    f.setGate(true);
    f.onOnline();
    f.handle({ kind: 'participants', platform: 'meet', at: timers.now(), participants: ROSTER });
    timers.advance(2000);
    expect(sent).toEqual([]);
  });
});

describe('privacy', () => {
  it('forwarder logs carry ids only, never names', () => {
    const { f, timers, logs, wall } = setup();
    f.setGate(true);
    f.handle({ kind: 'participants', platform: 'meet', at: wall(0), participants: ROSTER });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: wall(0) }] });
    timers.advance(2000);
    f.stop();
    expect(logs.length).toBeGreaterThan(0);
    for (const l of logs) expect(l).not.toMatch(/Example|You/);
  });
});

/* ---- through the runner and the real LiveConnection (fake socket) ---- */

const OPTS: CaptureOptions = {
  mic: false,
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  consent: { noticeVersion: '2026-12-02.1', method: 'user_confirmed', confirmedAt: '2026-12-02T10:00:00.000Z' },
};
const STARTED = { type: 'session.started', sessionId: 's1', resumeToken: 'r', config: {}, startedAt: '', services: {}, downloads: {} };

async function runnerWith(gate: (() => Promise<boolean>) | undefined) {
  const sockets: FakeSocket[] = [];
  const timers = new FakeTimers();
  const audio = fakeAudio(new CallLog());
  const runner = new MeetingRunner({
    capture: audio.deps,
    createSocket: (url) => {
      const s = new FakeSocket(url);
      sockets.push(s);
      return s;
    },
    wsUrl: 'ws://x/ws',
    publish: () => undefined,
    onFinished: () => undefined,
    timers,
    ...(gate ? { fetchPlatformSpeakers: gate } : {}),
  });
  await runner.start('sid', 'tok', OPTS);
  const frame = () => audio.worklet.port.onmessage?.({ data: new ArrayBuffer(3200) });
  return { runner, sockets, timers, frame };
}

const meetTexts = (s: FakeSocket) => s.texts().filter((m) => m.type.startsWith('meeting.'));
const SIGNAL_ROSTER = { kind: 'participants', platform: 'meet', at: 0, participants: ROSTER } as const;

describe('MeetingRunner: Meet signal gate end to end', () => {
  it('server without features.platformSpeakers (today): no meeting.* message, the session is unaffected', async () => {
    const { runner, sockets, timers, frame } = await runnerWith(async () => false);
    sockets[0]!.open();
    sockets[0]!.receive(STARTED);
    frame();
    runner.handleMeetSignal({ ...SIGNAL_ROSTER, at: timers.now() });
    runner.handleMeetSignal({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: timers.now() }] });
    timers.advance(3000);
    runner.stop();
    expect(meetTexts(sockets[0]!)).toEqual([]);
    expect(sockets[0]!.texts().map((m) => m.type)).toContain('session.end');
  });

  it('no gate function, or a config fetch that fails: also nothing is sent', async () => {
    for (const gate of [undefined, async () => Promise.reject(new Error('offline'))]) {
      const { runner, sockets, timers, frame } = await runnerWith(gate);
      sockets[0]!.open();
      sockets[0]!.receive(STARTED);
      frame();
      runner.handleMeetSignal({ ...SIGNAL_ROSTER, at: timers.now() });
      timers.advance(3000);
      expect(meetTexts(sockets[0]!)).toEqual([]);
    }
  });

  it('server with features.platformSpeakers: roster and edges go out over the live socket, stop closes the interval before session.end', async () => {
    const { runner, sockets, timers, frame } = await runnerWith(async () => true);
    await Promise.resolve();
    sockets[0]!.open();
    sockets[0]!.receive(STARTED);
    for (let i = 0; i < 10; i++) {
      timers.advance(100);
      frame();
    }
    runner.handleMeetSignal({ ...SIGNAL_ROSTER, at: timers.now() });
    runner.handleMeetSignal({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: timers.now() }] });
    timers.advance(1000);
    runner.stop();
    const types = sockets[0]!.texts().map((m) => m.type);
    expect(types).toContain('meeting.participants');
    const speaking = meetTexts(sockets[0]!).filter((m) => m.type === 'meeting.speaking') as unknown as Array<{ events: Array<{ speaking: boolean }> }>;
    expect(speaking.flatMap((m) => m.events.map((e) => e.speaking))).toEqual([true, false]);
    expect(types.indexOf('session.end')).toBeGreaterThan(types.lastIndexOf('meeting.speaking'));
  });

  it('after a v2 fallback (old server) the Meet messages are never sent', async () => {
    const sockets: FakeSocket[] = [];
    const conn = new LiveConnection({
      url: 'ws://x',
      token: 't',
      config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['tab'] },
      createSocket: (u) => (sockets.push(new FakeSocket(u)), sockets.at(-1)!),
      onMessage: () => undefined,
      onPhase: () => undefined,
      timers: new FakeTimers(),
    });
    conn.connect();
    sockets[0]!.open();
    sockets[0]!.receive({ type: 'error', fatal: true, error: { code: 'UNSUPPORTED_PROTOCOL_VERSION', message: 'server speaks 2' } });
    sockets[1]!.open();
    sockets[1]!.receive(STARTED);
    expect(conn.sendMeet({ type: 'meeting.speaking', platform: 'meet', events: [] })).toBe(false);
    expect(meetTexts(sockets[1]!)).toEqual([]);
  });

  it('LiveConnection.sendMeet works on v3 only while the session is active', () => {
    const sockets: FakeSocket[] = [];
    const conn = new LiveConnection({
      url: 'ws://x',
      token: 't',
      config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['tab'] },
      createSocket: (u) => (sockets.push(new FakeSocket(u)), sockets.at(-1)!),
      onMessage: () => undefined,
      onPhase: () => undefined,
      timers: new FakeTimers(),
    });
    const msg: MeetClientMessage = { type: 'meeting.speaking', platform: 'meet', events: [] };
    conn.connect();
    sockets[0]!.open();
    expect(conn.sendMeet(msg)).toBe(false); // not started yet
    sockets[0]!.receive(STARTED);
    expect(conn.sendMeet(msg)).toBe(true);
    expect(meetTexts(sockets[0]!)).toHaveLength(1);
  });
});
