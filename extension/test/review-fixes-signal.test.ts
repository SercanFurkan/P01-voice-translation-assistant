import { describe, expect, it } from 'vitest';
import type { MeetClientMessage, MeetParticipant } from '../src/meet/contract';
import { CAPPED_FLUSH_PAUSE_MS, MAX_MESSAGES_PER_FLUSH, MeetSignalForwarder } from '../src/offscreen/meet-signals';
import { MeetingRunner } from '../src/offscreen/runner';
import { SessionTimeline } from '../src/offscreen/timeline';
import type { CaptureOptions } from '../src/messages';
import { CallLog, FakeSocket, FakeTimers, fakeAudio } from './fakes';

const ROSTER: MeetParticipant[] = [
  { pid: 'p1', name: 'Ada Example', isSelf: false },
  { pid: 'p2', name: 'Bora Example', isSelf: false },
];

function forwarder(online = true) {
  const timers = new FakeTimers();
  const timeline = new SessionTimeline();
  for (let i = 10; i >= 1; i--) timeline.onFrame(timers.now() - (i - 1) * 100);
  const sent: MeetClientMessage[] = [];
  const f = new MeetSignalForwarder({ timeline, timers, send: (m) => (sent.push(m), true) });
  f.setGate(true);
  if (online) f.onOnline();
  return { f, timers, sent };
}

describe('speaking:false edges go out at once', () => {
  it('a stop is sent immediately, a start still waits for the 500 ms batch', () => {
    const { f, timers, sent } = forwarder();
    f.handle({ kind: 'participants', platform: 'meet', at: timers.now(), participants: ROSTER });
    timers.advance(10);
    sent.length = 0;
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: timers.now() }] });
    expect(sent).toEqual([]); // start: batched
    timers.advance(100);
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: false, at: timers.now() }] });
    // no timer advance: the stop (and the start before it, in order) is already on the wire
    expect(sent).toHaveLength(1);
    const events = sent[0]!.type === 'meeting.speaking' ? sent[0]!.events : [];
    expect(events.map((e) => [e.pid, e.speaking])).toEqual([['p1', true], ['p1', false]]);
    timers.advance(2000);
    expect(sent).toHaveLength(1); // nothing is sent twice
  });

  it('a stop while the batch timer is armed replaces the timer instead of doubling messages', () => {
    const { f, timers, sent } = forwarder();
    f.handle({ kind: 'participants', platform: 'meet', at: timers.now(), participants: ROSTER });
    timers.advance(10);
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p2', speaking: true, at: timers.now() }] });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: timers.now() }] });
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p2', speaking: false, at: timers.now() + 50 }] });
    const count = sent.length;
    timers.advance(1000);
    expect(sent.length).toBe(count);
  });

  it('a stop for someone who never started produces no message', () => {
    const { f, timers, sent } = forwarder();
    f.handle({ kind: 'participants', platform: 'meet', at: timers.now(), participants: ROSTER });
    timers.advance(10);
    sent.length = 0;
    f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: false, at: timers.now() }] });
    timers.advance(1000);
    expect(sent).toEqual([]);
  });
});

describe('reconnect flush is capped (gateway allows 20 messages a second)', () => {
  it('roster first, at most 10 messages per flush, the rest one pause later, nothing lost', () => {
    const { f, timers, sent } = forwarder(false);
    const people: MeetParticipant[] = Array.from({ length: 50 }, (_, i) => ({ pid: `p${i}`, name: `Person ${i}`, isSelf: false }));
    f.handle({ kind: 'participants', platform: 'meet', at: timers.now(), participants: people });
    // 50 people x 12 start/stop cycles = 1200 edges queued while offline
    let wall = timers.now();
    for (let cycle = 0; cycle < 12; cycle++) {
      for (const p of people) {
        f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: p.pid, speaking: true, at: (wall += 10) }] });
        f.handle({ kind: 'speaking', platform: 'meet', events: [{ pid: p.pid, speaking: false, at: (wall += 10) }] });
      }
    }
    expect(sent).toEqual([]);
    f.onOnline();
    timers.advance(1);
    expect(sent).toHaveLength(MAX_MESSAGES_PER_FLUSH);
    expect(sent[0]!.type).toBe('meeting.participants');
    timers.advance(CAPPED_FLUSH_PAUSE_MS);
    expect(sent.length).toBeGreaterThan(MAX_MESSAGES_PER_FLUSH);
    expect(sent.length).toBeLessThanOrEqual(MAX_MESSAGES_PER_FLUSH * 2);
    const speaking = sent.filter((m) => m.type === 'meeting.speaking');
    const events = speaking.flatMap((m) => (m.type === 'meeting.speaking' ? m.events : []));
    expect(events).toHaveLength(1200);
    for (const m of speaking) expect(m.type === 'meeting.speaking' && m.events.length <= 100).toBe(true);
  });
});

describe('SessionTimeline.dropFrames / audio dropped offline', () => {
  it('dropFrames takes frames off the count and never goes below zero', () => {
    const t = new SessionTimeline();
    for (let i = 0; i < 5; i++) t.onFrame(1000 + i * 100);
    t.dropFrames(2);
    expect(t.toTimelineMs(1400)).toBe(300);
    t.dropFrames(50);
    expect(t.toTimelineMs(1400)).toBe(0);
    t.dropFrames(-3);
    expect(t.toTimelineMs(1400)).toBe(0);
  });

  const OPTS: CaptureOptions = {
    mic: false,
    sourceLanguage: 'tr',
    targetLanguage: 'en',
    consent: { noticeVersion: '2026-12-02.1', method: 'user_confirmed', confirmedAt: '2026-12-02T10:00:00.000Z' },
  };
  const STARTED = { type: 'session.started', sessionId: 's1', resumeToken: 'r', config: {}, startedAt: '', services: {}, downloads: {} };

  function harness() {
    const sockets: FakeSocket[] = [];
    const timers = new FakeTimers();
    const audio = fakeAudio(new CallLog());
    const warnings: string[] = [];
    const runner = new MeetingRunner({
      capture: audio.deps,
      createSocket: (url) => (sockets.push(new FakeSocket(url)), sockets.at(-1)!),
      wsUrl: 'ws://x/ws',
      publish: (e) => {
        if (e.kind === 'warning') warnings.push(e.code);
      },
      onFinished: () => undefined,
      timers,
      fetchPlatformSpeakers: async () => true,
    });
    const frame = () => audio.worklet.port.onmessage?.({ data: new ArrayBuffer(3200) });
    const speakingAts = (s: FakeSocket) =>
      (s.texts().filter((m) => m.type === 'meeting.speaking') as unknown as Array<{ events: Array<{ at: number }> }>).flatMap((m) =>
        m.events.map((e) => e.at),
      );
    const binary = (s: FakeSocket) => s.sent.filter((x) => typeof x !== 'string').length;
    return { runner, sockets, timers, frame, warnings, speakingAts, binary };
  }

  it('a slow session.start (more than 10 s buffered): the edge time counts only the frames the server received', async () => {
    const h = harness();
    await h.runner.start('sid', 'tok', OPTS);
    // 15 s of audio is produced before the socket carries a session: 50 frames fall out of the 10 s buffer
    for (let i = 0; i < 150; i++) {
      h.timers.advance(100);
      h.frame();
    }
    expect(h.warnings).toContain('AUDIO_DROPPED');
    await Promise.resolve();
    h.sockets[0]!.open();
    h.sockets[0]!.receive(STARTED);
    expect(h.binary(h.sockets[0]!)).toBe(100); // the server hears 10 s, not 15 s
    h.runner.handleMeetSignal({ kind: 'participants', platform: 'meet', at: h.timers.now(), participants: ROSTER });
    h.runner.handleMeetSignal({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: h.timers.now() }] });
    h.timers.advance(600);
    // edge stamped at the instant of the last frame: exactly the audio the server holds
    expect(h.speakingAts(h.sockets[0]!)[0]).toBe(10_000);
  });

  it('an outage longer than 10 s after the session was live: later edges are not pushed ahead either', async () => {
    const h = harness();
    await h.runner.start('sid', 'tok', OPTS);
    await Promise.resolve();
    h.sockets[0]!.open();
    h.sockets[0]!.receive(STARTED);
    for (let i = 0; i < 50; i++) {
      h.timers.advance(100);
      h.frame();
    }
    const before = h.binary(h.sockets[0]!);
    h.sockets[0]!.drop();
    for (let i = 0; i < 200; i++) {
      h.timers.advance(100);
      h.frame(); // 20 s offline: 100 frames kept, 100 dropped
    }
    const s2 = h.sockets[1]!; // opened by the reconnect timer during the outage
    expect(s2).toBeDefined();
    s2.open();
    s2.receive({ type: 'session.snapshot', sessionId: 's1' });
    const received = before + h.binary(s2);
    expect(received).toBe(150);
    h.runner.handleMeetSignal({ kind: 'participants', platform: 'meet', at: h.timers.now(), participants: ROSTER });
    h.runner.handleMeetSignal({ kind: 'speaking', platform: 'meet', events: [{ pid: 'p1', speaking: true, at: h.timers.now() }] });
    h.timers.advance(600);
    const at = h.speakingAts(s2)[0]!;
    // stamped at the instant of the last frame: exactly the audio the server holds (without the fix: 5 s more)
    expect(at).toBe(received * 100);
  });
});

