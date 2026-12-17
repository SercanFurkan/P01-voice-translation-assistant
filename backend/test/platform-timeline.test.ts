import { describe, expect, it } from 'vitest';
import { MAX_INTERVALS, PlatformTimeline } from '../src/speakers/platform-timeline';

const roster = (t: PlatformTimeline, at: number, list: Array<[string, string, boolean?]>) =>
  t.setParticipants({ type: 'meeting.participants', platform: 'meet', at, participants: list.map(([pid, name, isSelf]) => ({ pid, name, isSelf: isSelf === true })) });
const edges = (t: PlatformTimeline, list: Array<[string, boolean, number]>) => t.addEdges('meet', list.map(([pid, speaking, at]) => ({ pid, speaking, at })));

describe('PlatformTimeline', () => {
  it('no data: never an owner', () => {
    const t = new PlatformTimeline();
    expect(t.hasData).toBe(false);
    expect(t.owner(0, 1000, 0)).toBeNull();
  });

  it('one participant covering ≥ 60 % owns the segment; offset shifts intervals back', () => {
    const t = new PlatformTimeline();
    edges(t, [['a', true, 1500], ['a', false, 3500]]);
    expect(t.owner(1000, 3000, 500)).toBe('a'); // shifted to 1000..3000
    expect(t.owner(1000, 3000, 0)).toBe('a'); // 1500..3000 = 75 %
    expect(t.owner(0, 3000, 0)).toBeNull(); // 1500..3000 = 50 %
  });

  it('below the share or two people at once -> null', () => {
    const t = new PlatformTimeline();
    edges(t, [['a', true, 0], ['a', false, 500], ['b', true, 0], ['b', false, 1000]]);
    expect(t.owner(0, 1000, 0)).toBe('b');
    edges(t, [['a', true, 2000], ['b', true, 2000], ['a', false, 3000], ['b', false, 3000]]);
    expect(t.owner(2000, 3000, 0)).toBeNull();
    expect(t.owner(4000, 5000, 0)).toBeNull();
  });

  it('an open interval counts as still speaking; out-of-order edges in a batch are sorted', () => {
    const t = new PlatformTimeline();
    edges(t, [['a', false, 900], ['a', true, 100]]);
    expect(t.owner(100, 900, 0)).toBe('a');
    edges(t, [['b', true, 5000]]);
    expect(t.owner(5000, 8000, 0)).toBe('b');
  });

  it('a participant who leaves while speaking stops at the roster time; renames are reported', () => {
    const t = new PlatformTimeline();
    roster(t, 0, [['a', 'Ana'], ['b', 'Bo']]);
    edges(t, [['a', true, 1000]]);
    expect(roster(t, 2000, [['b', 'Bob']])).toEqual(['b']);
    expect(t.participant('a')).toBeUndefined();
    expect(t.intervals(10_000, 0)).toEqual([{ pid: 'a', startMs: 1000, endMs: 2000 }]);
  });

  it('keeps at most MAX_INTERVALS closed intervals', () => {
    const t = new PlatformTimeline();
    for (let i = 0; i <= MAX_INTERVALS; i++) edges(t, [['a', true, i * 10], ['a', false, i * 10 + 5]]);
    expect(t.intervals(0, 0)).toHaveLength(MAX_INTERVALS);
  });
});
