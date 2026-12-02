import { describe, expect, it } from 'vitest';
import type { LiveNotesHealth, LiveNotesRequest, MeetingNotes, SessionState, TranscriptSegment } from '@p01/shared';
import { silentLogger } from '../src/log';
import { LiveNotesScheduler, type Clock, type LiveNotesHost } from '../src/session/live-notes-scheduler';
import { NotesUsageTotals } from '../src/session/notes-call';
import { FakeLiveNotes, fakeNotes } from './helpers/fake-services';
import { deferred, err, openHarness, tick } from './helpers/fakes';
import { SAMPLE_CONFIG } from './helpers/sample';

/** Manual clock: nothing happens unless the test advances it and calls tick(). */
class ManualClock implements Clock {
  t = 1_000_000;
  fn: (() => void) | null = null;
  intervalMs = 0;
  now(): number {
    return this.t;
  }
  setInterval(fn: () => void, ms: number): unknown {
    this.fn = fn;
    this.intervalMs = ms;
    return 1;
  }
  clearInterval(): void {
    this.fn = null;
  }
  advance(ms: number): void {
    this.t += ms;
  }
}

function seg(i: number): TranscriptSegment {
  return { id: `seg-${i}`, index: i, text: `s${i}`, language: 'tr', startMs: i, endMs: i + 1, source: 'mic', translation: null, finalizedAt: '' };
}

function setup(opts: { intervalMs?: number; minNew?: number } = {}) {
  const clock = new ManualClock();
  const updater = new FakeLiveNotes();
  const state = { value: 'active' as SessionState, segments: [] as TranscriptSegment[], draft: null as MeetingNotes | null, acceptOk: true, persisted: 0 };
  const healths: LiveNotesHealth[] = [];
  const host: LiveNotesHost = {
    id: 'sess-1',
    config: { ...SAMPLE_CONFIG, notesLanguages: ['tr', 'en'] },
    startedAt: new Date(clock.t),
    state: () => state.value,
    segments: () => state.segments,
    speakers: () => [],
    previous: () => state.draft,
    accept: (n) => {
      if (!state.acceptOk) return false;
      state.draft = n;
      return true;
    },
    persist: async () => {
      state.persisted++;
    },
    onHealth: (h) => healths.push(h),
  };
  const scheduler = new LiveNotesScheduler({
    host,
    updater,
    log: silentLogger,
    totals: new NotesUsageTotals(),
    intervalMs: opts.intervalMs ?? 180_000,
    minNewSegments: opts.minNew ?? 8,
    timeoutMs: 30_000,
    clock,
  });
  scheduler.start();
  const addSegments = (n: number): void => {
    for (let i = 0; i < n; i++) state.segments.push(seg(state.segments.length));
  };
  return { clock, updater, state, healths, scheduler, addSegments };
}

describe('LiveNotesScheduler: trigger rules', () => {
  it('ticks every min(5 s, interval)', () => {
    expect(setup().clock.intervalMs).toBe(5000);
    expect(setup({ intervalMs: 1000 }).clock.intervalMs).toBe(1000);
  });

  it('first run needs min(60 s, interval) since the start AND the minimum number of new segments', async () => {
    const s = setup();
    s.addSegments(7);
    s.clock.advance(120_000);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(0); // 7 < 8 new segments
    s.addSegments(1);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(1);

    const early = setup();
    early.addSegments(20);
    early.clock.advance(59_999);
    await early.scheduler.tick();
    expect(early.updater.calls).toHaveLength(0); // before 60 s
    early.clock.advance(1);
    await early.scheduler.tick();
    expect(early.updater.calls).toHaveLength(1);

    const shortInterval = setup({ intervalMs: 1000, minNew: 1 });
    shortInterval.addSegments(1);
    shortInterval.clock.advance(1000);
    await shortInterval.scheduler.tick();
    expect(shortInterval.updater.calls).toHaveLength(1); // first run threshold = min(60 s, 1 s)
  });

  it('later runs need the interval since the last attempt and min new segments beyond the covered ones', async () => {
    const s = setup();
    s.addSegments(10);
    s.clock.advance(60_000);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(1);
    expect(s.state.draft!.coveredSegmentCount).toBe(10);

    s.addSegments(8);
    s.clock.advance(179_999);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(1); // interval not elapsed
    s.clock.advance(1);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(2);
    expect(s.updater.calls[1]!.previous).toMatchObject({ coveredSegmentCount: 10 });
    expect(s.updater.calls[1]!.segments).toHaveLength(18);

    s.addSegments(7); // only 7 new beyond the 18 covered
    s.clock.advance(500_000);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(2);
  });

  it('request: language is the primary, first call has previous null', async () => {
    const s = setup();
    s.addSegments(8);
    s.clock.advance(60_000);
    await s.scheduler.tick();
    const req = s.updater.calls[0] as LiveNotesRequest;
    expect(req).toMatchObject({ sessionId: 'sess-1', language: 'tr', previous: null });
  });

  it('at most one update in flight', async () => {
    const s = setup({ minNew: 1 });
    const gate = deferred<MeetingNotes>();
    s.updater.impl = () => gate.promise;
    s.addSegments(5);
    s.clock.advance(60_000);
    const first = s.scheduler.tick();
    s.addSegments(50);
    s.clock.advance(1_000_000);
    await s.scheduler.tick(); // while the first is in flight
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(1);
    gate.resolve(fakeNotes({ sessionId: 'sess-1', language: 'tr', kind: 'live', coveredSegmentCount: 5 }));
    await first;
    expect(s.state.persisted).toBe(1);
  });

  it('nothing while detached/ending, nothing after stop(), nothing in silence', async () => {
    const s = setup({ minNew: 1 });
    s.addSegments(5);
    s.clock.advance(60_000);
    s.state.value = 'detached';
    await s.scheduler.tick();
    s.state.value = 'ending';
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(0);
    s.state.value = 'active';
    s.scheduler.stop();
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(0);

    const silent = setup({ minNew: 1 });
    silent.clock.advance(3_600_000);
    for (let i = 0; i < 100; i++) await silent.scheduler.tick();
    expect(silent.updater.calls).toHaveLength(0);
  });
});

describe('LiveNotesScheduler: health and failures', () => {
  async function failingRuns(s: ReturnType<typeof setup>, n: number, code = 'NOTES_FAILED' as const): Promise<void> {
    s.updater.impl = async () => {
      throw err(code, true);
    };
    for (let i = 0; i < n; i++) {
      s.addSegments(1);
      s.clock.advance(1_000_000);
      await s.scheduler.tick();
    }
  }

  it('3 failures -> degraded, 6 -> down; the previous draft is kept; first success -> ok', async () => {
    const s = setup({ minNew: 1 });
    s.addSegments(1);
    s.clock.advance(60_000);
    await s.scheduler.tick(); // success: draft covers 1
    const draft = s.state.draft;
    expect(draft).not.toBeNull();

    await failingRuns(s, 2);
    expect(s.healths).toEqual([]);
    await failingRuns(s, 1);
    expect(s.healths).toEqual(['degraded']);
    await failingRuns(s, 2);
    expect(s.healths).toEqual(['degraded']);
    await failingRuns(s, 1);
    expect(s.healths).toEqual(['degraded', 'down']);
    expect(s.state.draft).toBe(draft);
    expect(s.state.persisted).toBe(1); // failures do not touch the disk

    s.updater.impl = new FakeLiveNotes().impl;
    s.addSegments(1);
    s.clock.advance(1_000_000);
    await s.scheduler.tick();
    expect(s.healths).toEqual(['degraded', 'down', 'ok']);
    expect(s.scheduler.health).toBe('ok');
  });

  it('while down the interval doubles', async () => {
    const s = setup({ minNew: 1, intervalMs: 10_000 });
    await failingRuns(s, 6);
    expect(s.scheduler.health).toBe('down');
    const calls = s.updater.calls.length;
    s.addSegments(1);
    s.clock.advance(10_000);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(calls); // 10 s is not enough while down
    s.clock.advance(10_000);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(calls + 1);
  });

  it('LLM_AUTH_FAILED stops live notes for the session (down, no more calls)', async () => {
    const s = setup({ minNew: 1 });
    s.addSegments(1);
    s.clock.advance(60_000);
    s.updater.impl = async () => {
      throw err('LLM_AUTH_FAILED', false);
    };
    await s.scheduler.tick();
    expect(s.healths).toEqual(['down']);
    s.updater.impl = new FakeLiveNotes().impl;
    s.addSegments(10);
    s.clock.advance(10_000_000);
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(1);
  });

  it('an update that finishes after the primary notes are ready is dropped (not persisted)', async () => {
    const s = setup({ minNew: 1 });
    s.addSegments(2);
    s.clock.advance(60_000);
    s.state.acceptOk = false;
    await s.scheduler.tick();
    expect(s.updater.calls).toHaveLength(1);
    expect(s.state.draft).toBeNull();
    expect(s.state.persisted).toBe(0);
  });
});

describe('LiveNotesScheduler: cost guard', () => {
  it('a 60-minute meeting with constant speech makes at most ceil(60/3)+1 calls', async () => {
    const s = setup({ minNew: 8 });
    for (let sec = 0; sec <= 3600; sec += 5) {
      if (sec % 10 === 0) s.addSegments(1); // a final every 10 s
      s.clock.advance(5000);
      await s.scheduler.tick();
    }
    expect(s.updater.calls.length).toBeGreaterThan(5);
    expect(s.updater.calls.length).toBeLessThanOrEqual(Math.ceil(60 / 3) + 1);
  });
});

describe('Session wiring', () => {
  it('draft -> notes.live, notes.json, snapshot; stops at the end; a late draft is accepted only before the primary is ready', async () => {
    const clock = new ManualClock();
    const h = await openHarness({
      env: { LIVE_NOTES_MIN_NEW_SEGMENTS: '1', LIVE_NOTES_INTERVAL_MS: '1000' },
      liveNotesClock: clock,
    });
    h.stt.current.final('Bir.', 'tr', 0, 100);
    await tick();
    h.translator.calls[0]!.succeed();
    clock.advance(1000);
    await clock.fn!();
    await h.session.liveScheduler!.settled();

    const live = h.sink.ofType('notes.live');
    expect(live).toHaveLength(1);
    expect(live[0]!.notes).toMatchObject({ kind: 'live', language: 'tr', coveredSegmentCount: 1 });
    const { readFileSync } = await import('node:fs');
    const onDisk = JSON.parse(readFileSync(`${h.deps.config.dataDir}/sessions/${h.session.id}/notes.json`, 'utf8'));
    expect(onDisk.live.kind).toBe('live');
    expect(h.session.view().liveNotes).toMatchObject({ kind: 'live' });

    h.session.detach();
    h.session.attach(h.sink);
    expect(h.sink.ofType('session.snapshot')[0]).toMatchObject({ liveNotes: { kind: 'live' }, finalNotes: [] });

    await h.session.end('user');
    expect(clock.fn).toBeNull(); // scheduler stopped
    await h.session.settled();
    expect(h.sink.ofType('notes.ready')).toHaveLength(1);
    // primary is ready: a late live result is refused
    expect(h.session.notes.acceptLive(fakeNotes({ sessionId: h.session.id, language: 'tr', kind: 'live' }))).toBe(false);
    expect(h.sink.ofType('notes.live')).toHaveLength(1);
    // the draft stays available after the meeting
    expect(h.session.view().liveNotes).not.toBeNull();
  });

  it('status.liveNotes reflects health changes (degraded after 3 failures)', async () => {
    const clock = new ManualClock();
    const live = new FakeLiveNotes();
    live.impl = async () => {
      throw err('NOTES_FAILED', true);
    };
    const h = await openHarness({ env: { LIVE_NOTES_MIN_NEW_SEGMENTS: '1', LIVE_NOTES_INTERVAL_MS: '1000' }, liveNotes: live, liveNotesClock: clock });
    expect(h.session.statusMessage()).toMatchObject({ liveNotes: 'ok' });
    for (let i = 0; i < 3; i++) {
      h.stt.current.final(`S${i}.`, 'tr', i, i + 1);
      clock.advance(2000);
      await clock.fn!();
      await h.session.liveScheduler!.settled();
    }
    expect(h.sink.ofType('status').at(-1)).toMatchObject({ liveNotes: 'degraded', state: 'active' });
    expect(h.sink.ofType('notes.live')).toHaveLength(0);
  });

  it('LIVE_NOTES=false: status.liveNotes is "off", no scheduler, no calls', async () => {
    const h = await openHarness({ env: { LIVE_NOTES: 'false' } });
    expect(h.session.config.liveNotes).toBe(false);
    expect(h.session.liveScheduler).toBeNull();
    expect(h.session.statusMessage()).toMatchObject({ liveNotes: 'off' });
    expect(h.liveNotes.calls).toHaveLength(0);
  });
});
