import { describe, expect, it } from 'vitest';
import { MAX_MEETING_PARTICIPANTS } from '@p01/shared';
import { MAX_DEPARTED, MAX_INTERVALS, PlatformTimeline, pageNameKey } from '../src/speakers/platform-timeline';

const roster = (t: PlatformTimeline, at: number, list: Array<[string, string, boolean?]>) =>
  t.setParticipants({ type: 'meeting.participants', platform: 'meet', at, participants: list.map(([pid, name, isSelf]) => ({ pid, name, isSelf: isSelf === true })) });
const edges = (t: PlatformTimeline, list: Array<[string, boolean, number]>) => t.addEdges('meet', list.map(([pid, speaking, at]) => ({ pid, speaking, at })));
const withRoster = (...pids: string[]) => {
  const t = new PlatformTimeline();
  roster(t, 0, pids.map((p) => [p, p.toUpperCase()]));
  return t;
};

describe('PlatformTimeline', () => {
  it('no data: never an owner', () => {
    const t = new PlatformTimeline();
    expect(t.hasData).toBe(false);
    expect(t.owner(0, 1000, 0)).toEqual({ kind: 'none' });
  });

  it('one participant covering ≥ 60 % owns the segment; offset shifts intervals back', () => {
    const t = withRoster('a');
    edges(t, [['a', true, 1500], ['a', false, 3500]]);
    expect(t.owner(1000, 3000, 500)).toEqual({ kind: 'owner', pid: 'a' }); // shifted to 1000..3000
    expect(t.owner(1000, 3000, 0)).toEqual({ kind: 'owner', pid: 'a' }); // 1500..3000 = 75 %
    expect(t.owner(0, 3000, 0)).toEqual({ kind: 'none' }); // 1500..3000 = 50 %
  });

  it('below the share or two people at once -> none', () => {
    const t = withRoster('a', 'b');
    edges(t, [['a', true, 0], ['a', false, 500], ['b', true, 0], ['b', false, 1000]]);
    expect(t.owner(0, 1000, 0)).toEqual({ kind: 'owner', pid: 'b' });
    edges(t, [['a', true, 2000], ['b', true, 2000], ['a', false, 3000], ['b', false, 3000]]);
    expect(t.owner(2000, 3000, 0)).toEqual({ kind: 'none' });
  });

  it('off-roster edges create no state (review: unbounded open map)', () => {
    const t = withRoster('a');
    for (let i = 0; i < 1000; i++) expect(edges(t, [[`ghost-${i}`.padEnd(128, 'x'), true, i]])).toBe(0);
    expect(t.openCount).toBe(0);
    expect(t.intervals(10_000, 0)).toEqual([]);
    expect(t.horizon).toBe(-Infinity); // the roster never moves it, off-roster edges neither
    // Open intervals never exceed the roster cap.
    const big = new PlatformTimeline();
    const pids = Array.from({ length: MAX_MEETING_PARTICIPANTS }, (_, i) => `p${i}`);
    roster(big, 0, pids.map((p) => [p, p]));
    edges(big, pids.map((p) => [p, true, 10] as [string, boolean, number]));
    expect(big.openCount).toBe(MAX_MEETING_PARTICIPANTS);
  });

  it('flood of fresh off-roster pids stays bounded in size and time (review repro)', () => {
    const t = withRoster('a', 'b');
    const started = performance.now();
    for (let msg = 0; msg < 2000; msg++) {
      const batch: Array<[string, boolean, number]> = [];
      for (let i = 0; i < 100; i++) batch.push([`${msg}-${i}-`.padEnd(128, 'z'), true, msg * 50 + i]);
      edges(t, batch);
    }
    expect(t.openCount).toBe(0);
    for (let i = 0; i < 100; i++) t.owner(1000, 2000, 500);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('data horizon: open intervals count up to it; a segment ending past it + 300 ms waits (review: stale open interval)', () => {
    const t = withRoster('ali', 'bob');
    edges(t, [['ali', true, 0]]);
    expect(t.horizon).toBe(0);
    // Bob's short line right after Ali: Ali's stop edge has not arrived yet -> wait, not Ali.
    expect(t.owner(5000, 6000, 0)).toEqual({ kind: 'wait' });
    // The stop edge and Bob's edges arrive late; now Bob owns it.
    edges(t, [['ali', false, 4900], ['bob', true, 4950], ['bob', false, 6100]]);
    expect(t.owner(5000, 6000, 0)).toEqual({ kind: 'owner', pid: 'bob' });
    // A monologue without edges: the open interval reaches the horizon the session clock gives.
    edges(t, [['ali', true, 7000]]);
    expect(t.owner(7000, 9000, 0)).toEqual({ kind: 'wait' });
    t.advanceHorizon(9000);
    expect(t.owner(7000, 9000, 0)).toEqual({ kind: 'owner', pid: 'ali' });
    t.advanceHorizon(100); // never moves back
    expect(t.horizon).toBe(9000);
  });

  it('monologue: a 1.5 s segment inside one open interval is owned once only the page-quiet horizon passes its page-time end (review I1)', () => {
    const t = withRoster('ali', 'bob');
    edges(t, [['ali', true, 500]]);
    // Segment [9500, 11000] in audio time ends at 11500 in page time (offset 500).
    t.advanceHorizon(10_700); // the old check (audio end vs horizon + 300) decided here and clipped the open interval at 10 200
    expect(t.owner(9500, 11_000, 500)).toEqual({ kind: 'wait' });
    t.advanceHorizon(11_200); // 11 500 ≤ 11 200 + 300: decided, the open interval counts up to the segment end
    expect(t.owner(9500, 11_000, 500)).toEqual({ kind: 'owner', pid: 'ali' });
    // Short sentences too, whatever their length.
    for (const len of [300, 800, 1500, 1999]) expect(t.owner(11_000 - len, 11_000, 500)).toEqual({ kind: 'owner', pid: 'ali' });
  });

  it('provisional: never waits, open intervals count up to the horizon only', () => {
    const t = withRoster('ali');
    edges(t, [['ali', true, 500]]);
    t.advanceHorizon(5000);
    expect(t.owner(6000, 7000, 500, { provisional: true })).toEqual({ kind: 'none' }); // beyond the horizon: unknown
    expect(t.owner(3000, 4000, 500, { provisional: true })).toEqual({ kind: 'owner', pid: 'ali' });
    expect(t.owner(6000, 7000, 500)).toEqual({ kind: 'wait' });
  });

  it('roster messages never move the horizon; an edge marked horizon: false neither (review M1/M2)', () => {
    const t = new PlatformTimeline();
    roster(t, 50_000, [['a', 'Ana']]);
    expect(t.horizon).toBe(-Infinity);
    t.addEdges('meet', [{ pid: 'a', speaking: true, at: 1000 }]);
    expect(t.horizon).toBe(1000);
    t.addEdges('meet', [{ pid: 'a', speaking: false, at: 9000, horizon: false }]);
    expect(t.horizon).toBe(1000);
    expect(t.openCount).toBe(0);
    expect(t.intervals(0, 0)).toEqual([{ pid: 'a', startMs: 1000, endMs: 9000 }]);
  });

  it('empty roster: nothing can name anyone later, so it decides at once (fail-safe)', () => {
    const t = new PlatformTimeline();
    roster(t, 0, []);
    expect(t.owner(0, 2000, 500)).toEqual({ kind: 'none' });
  });

  it('a participant who left while their sentence is undecided still owns it; the departed list is bounded (review I3)', () => {
    const t = withRoster('ali', 'bob');
    edges(t, [['ali', true, 500]]);
    roster(t, 3000, [['bob', 'BOB']]); // Ali leaves: interval closed at 3000
    expect(t.owner(500, 2400, 500)).toEqual({ kind: 'wait' });
    edges(t, [['bob', true, 6000]]);
    expect(t.owner(500, 2400, 500)).toEqual({ kind: 'owner', pid: 'ali' });
    expect(t.known('ali')?.name).toBe('ALI');
    // Rejoin: back in the roster, out of the departed list.
    roster(t, 7000, [['bob', 'BOB'], ['ali', 'Ali B']]);
    expect(t.participant('ali')?.name).toBe('Ali B');
    // Many leave: at most MAX_DEPARTED are remembered (oldest forgotten first).
    const many = new PlatformTimeline();
    const pids = Array.from({ length: MAX_DEPARTED + 10 }, (_, i) => `p${i}`);
    for (const pid of pids) {
      roster(many, 0, [[pid, pid]]);
      roster(many, 0, []);
    }
    expect(many.known('p0')).toBeUndefined();
    expect(many.known(pids.at(-1)!)).toBeDefined();
    expect(pids.filter((p) => many.known(p) !== undefined)).toHaveLength(MAX_DEPARTED);
  });

  it('out-of-order edges in a batch are sorted', () => {
    const t = withRoster('a');
    edges(t, [['a', false, 900], ['a', true, 100]]);
    expect(t.owner(100, 900, 0)).toEqual({ kind: 'owner', pid: 'a' });
  });

  it('a participant who leaves while speaking stops at the roster time; their closed interval still counts; renames are reported', () => {
    const t = new PlatformTimeline();
    roster(t, 0, [['a', 'Ana'], ['b', 'Bo']]);
    edges(t, [['a', true, 1000]]);
    expect(roster(t, 2000, [['b', 'Bob']])).toEqual(['b']);
    expect(t.participant('a')).toBeUndefined();
    expect(t.intervals(10_000, 0)).toEqual([{ pid: 'a', startMs: 1000, endMs: 2000 }]);
    expect(t.known('a')).toEqual({ pid: 'a', name: 'Ana', isSelf: false });
    t.advanceHorizon(2000);
    expect(t.owner(1000, 2000, 0)).toEqual({ kind: 'owner', pid: 'a' });
  });

  it('nameIsShared / pageNameKey', () => {
    const t = new PlatformTimeline();
    roster(t, 0, [['a', 'Ana  Bell'], ['b', 'ana bell'], ['c', 'Cem']]);
    expect(pageNameKey('Ana  Bell')).toBe('ana bell');
    expect(t.nameIsShared('a', 'Ana Bell')).toBe(true);
    expect(t.nameIsShared('c', 'Cem')).toBe(false);
  });

  it('keeps at most MAX_INTERVALS closed intervals', () => {
    const t = withRoster('a');
    for (let i = 0; i <= MAX_INTERVALS; i++) edges(t, [['a', true, i * 10], ['a', false, i * 10 + 5]]);
    expect(t.intervals(0, 0)).toHaveLength(MAX_INTERVALS);
    expect(t.closedCount).toBe(MAX_INTERVALS);
    // Far past the cap (amortized trim): still bounded, the newest kept, the oldest gone.
    const started = performance.now();
    for (let i = MAX_INTERVALS + 1; i <= 3 * MAX_INTERVALS; i++) edges(t, [['a', true, i * 10], ['a', false, i * 10 + 5]]);
    expect(performance.now() - started).toBeLessThan(2000);
    expect(t.closedCount).toBe(MAX_INTERVALS);
    const all = t.intervals(0, 0);
    expect(all[0]!.startMs).toBe((2 * MAX_INTERVALS + 1) * 10);
    expect(all.at(-1)!.startMs).toBe(3 * MAX_INTERVALS * 10);
  });
});
