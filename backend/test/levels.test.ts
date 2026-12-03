import { describe, expect, it } from 'vitest';
import { LEVEL_RING_FRAMES, LevelTimeline, MAX_LEVELS_AHEAD_MS } from '../src/speakers/levels';
import { attributeSource, classifyFrame } from '../src/speakers/source-attributor';
import { LocalUserTracker, channelFor } from '../src/speakers/local-user';
import { levelsRejectionMessage, parseClientMessage } from '../src/ws/guards';

const msg = (over: Record<string, unknown> = {}) => ({
  type: 'audio.levels',
  fromMs: 0,
  frameMs: 100,
  mic: [-30, -30],
  tab: [-80, -80],
  ...over,
});
const parse = (m: unknown, v: 2 | 3 = 3) => parseClientMessage(JSON.stringify(m), v);
const rejected = (m: unknown, v: 2 | 3 = 3) => {
  const r = parse(m, v);
  if (r.ok) throw new Error('expected failure');
  return r;
};

describe('audio.levels guard', () => {
  it('accepts a valid message on v3', () => {
    expect(parse(msg())).toEqual({ ok: true, message: msg() });
  });

  it('v2 (and not yet started) sockets: non-fatal INVALID_MESSAGE', () => {
    const r = rejected(msg(), 2);
    expect(r.fatal).toBe(false);
    expect(r.error.code).toBe('INVALID_MESSAGE');
    expect(parseClientMessage(JSON.stringify(msg())).ok).toBe(false);
  });

  it.each([
    ['frameMs 50', { frameMs: 50 }],
    ['frameMs missing', { frameMs: undefined }],
    ['unequal lengths', { mic: [-30], tab: [-30, -30] }],
    ['empty', { mic: [], tab: [] }],
    ['51 values', { mic: Array(51).fill(-30), tab: Array(51).fill(-30) }],
    ['not arrays', { mic: 'x', tab: 'y' }],
    ['float', { mic: [-30.5, -30], tab: [-30, -30] }],
    ['above 0', { mic: [1, -30], tab: [-30, -30] }],
    ['below -100', { mic: [-101, -30], tab: [-30, -30] }],
    ['NaN as null', { mic: [null, -30], tab: [-30, -30] }],
    ['string value', { mic: ['-30', -30], tab: [-30, -30] }],
    ['negative fromMs', { fromMs: -100 }],
    ['float fromMs', { fromMs: 10.5 }],
    ['fromMs string', { fromMs: '0' }],
  ])('rejects %s non-fatally', (_name, over) => {
    const r = rejected(msg(over));
    expect(r.fatal).toBe(false);
    expect(r.error.code).toBe('INVALID_MESSAGE');
  });

  it('accepts exactly 50 values and the range edges', () => {
    expect(parse(msg({ mic: Array(50).fill(0), tab: Array(50).fill(-100) })).ok).toBe(true);
  });
});

describe('LevelTimeline', () => {
  const m = (fromMs: number, n = 10, mic = -30, tab = -80) => ({ fromMs, frameMs: 100, mic: Array(n).fill(mic), tab: Array(n).fill(tab) });

  it('stores frames and returns them by time range', () => {
    const t = new LevelTimeline();
    expect(t.add(m(0, 10), 1000)).toBeNull();
    expect(t.hasLevels).toBe(true);
    expect(t.frames(0, 300)).toEqual(Array(3).fill({ mic: -30, tab: -80 }));
    expect(t.frames(900, 1200)).toEqual([{ mic: -30, tab: -80 }, null, null]);
  });

  it('enforces monotonic fromMs (no overlap with the previous message)', () => {
    const t = new LevelTimeline();
    expect(t.add(m(0, 10), 1000)).toBeNull();
    expect(t.add(m(900, 2), 1000)).toBe('order');
    expect(t.add(m(1000, 2), 1100)).toBeNull();
    expect(t.add(m(0, 1), 1100)).toBe('order');
  });

  it('allows a gap and leaves skipped frames missing', () => {
    const t = new LevelTimeline();
    t.add(m(0, 2), 5000);
    t.add(m(1000, 2), 5000);
    expect(t.frames(200, 1000).every((f) => f === null)).toBe(true);
    expect(t.frames(1000, 1100)[0]).not.toBeNull();
  });

  it('rejects a message more than 10 s beyond the audio received, changing nothing', () => {
    const t = new LevelTimeline();
    expect(t.add(m(MAX_LEVELS_AHEAD_MS + 1001, 1), 1000)).toBe('ahead');
    expect(t.hasLevels).toBe(false);
    expect(t.add(m(MAX_LEVELS_AHEAD_MS + 1000, 1), 1000)).toBeNull();
  });

  it('validates shape itself', () => {
    expect(new LevelTimeline().add({ ...m(0), mic: [-30], tab: [] }, 0)).toBe('length');
  });

  it('is bounded: frames older than 5 minutes are trimmed', () => {
    const t = new LevelTimeline();
    let at = 0;
    const total = LEVEL_RING_FRAMES + 100;
    while (at < total) {
      t.add(m(at * 100, 50), at * 100 + 5000);
      at += 50;
    }
    expect(t.frames(0, 100)[0]).toBeNull();
    expect(t.frames((total - 1) * 100, total * 100)[0]).not.toBeNull();
    expect(t.frames((total - LEVEL_RING_FRAMES) * 100, (total - LEVEL_RING_FRAMES + 1) * 100)[0]).not.toBeNull();
  });
});

describe('SourceAttributor', () => {
  const frames = (n: number, mic: number, tab: number) => Array(n).fill({ mic, tab });
  const both = ['mic', 'tab'] as const;

  it('local: mic far above tab -> mic', () => {
    expect(attributeSource(frames(20, -25, -70), both)).toBe('mic');
  });
  it('remote: tab far above mic -> tab', () => {
    expect(attributeSource(frames(20, -80, -25), both)).toBe('tab');
  });
  it('echo: mic hears the tab 15 dB down -> tab, never mic', () => {
    expect(classifyFrame({ mic: -40, tab: -25 })).toBe('tab');
    expect(attributeSource(frames(20, -40, -25), both)).toBe('tab');
  });
  it('overlap (both loud, within 6 dB) -> mixed', () => {
    expect(attributeSource(frames(20, -25, -28), both)).toBe('mixed');
  });
  it('mixed when neither source reaches 70% of voiced frames', () => {
    expect(attributeSource([...frames(13, -25, -70), ...frames(7, -70, -25)], both)).toBe('mixed');
    expect(attributeSource([...frames(16, -25, -70), ...frames(4, -70, -25)], both)).toBe('mic'); // 80%
  });
  it('silent frames do not count against dominance', () => {
    expect(attributeSource([...frames(5, -25, -70), ...frames(15, -90, -95)], both)).toBe('mic');
  });
  it('no voiced frame -> mixed', () => {
    expect(attributeSource(frames(20, -80, -90), both)).toBe('mixed');
  });
  it('missing levels -> mixed (none, or coverage below 60%)', () => {
    expect(attributeSource(Array(10).fill(null), both)).toBe('mixed');
    expect(attributeSource([], both)).toBe('mixed');
    expect(attributeSource([...frames(5, -25, -70), ...Array(5).fill(null)], both)).toBe('mixed'); // 50%
    expect(attributeSource([...frames(6, -25, -70), ...Array(4).fill(null)], both)).toBe('mic'); // 60%
  });
  it('is not applied unless the session captures both sources', () => {
    expect(attributeSource(frames(20, -25, -70), ['mic'], 'mic')).toBe('mic');
    expect(attributeSource(frames(20, -25, -70), ['tab'], 'tab')).toBe('tab');
  });
});

describe('local user', () => {
  const root = (id: string) => id;
  const tracker = (rows: Array<[string, 'mic' | 'tab' | 'mixed', number]>) => {
    const t = new LocalUserTracker();
    for (const [id, s, ms] of rows) t.add(id, s, ms);
    return t;
  };

  it('needs >= 80% mic share over >= 20 s', () => {
    expect(tracker([['a', 'mic', 25_000]]).candidate(root)).toBe('a');
    expect(tracker([['a', 'mic', 19_000]]).candidate(root)).toBeNull();
    expect(tracker([['a', 'mic', 16_000], ['a', 'tab', 4_000]]).candidate(root)).toBe('a'); // exactly 80%
    expect(tracker([['a', 'mic', 15_000], ['a', 'tab', 5_000]]).candidate(root)).toBeNull(); // 75%
  });
  it('mixed segments count toward the total only', () => {
    expect(tracker([['a', 'mic', 20_000], ['a', 'mixed', 10_000]]).candidate(root)).toBeNull();
  });
  it('picks at most one: the highest share', () => {
    const t = tracker([['a', 'mic', 21_000], ['a', 'tab', 1_000], ['b', 'mic', 30_000]]);
    expect(t.candidate(root)).toBe('b');
  });
  it('aggregates merged speakers on their root', () => {
    const t = tracker([['a', 'mic', 12_000], ['b', 'mic', 12_000]]);
    expect(t.candidate(root)).toBeNull();
    expect(t.candidate((id) => 'a')).toBe('a');
    expect(t.candidate(() => undefined)).toBeNull();
  });
  it('maps channels', () => {
    expect(channelFor('mic')).toBe('me');
    expect(channelFor('tab')).toBe('others');
    expect(channelFor('mixed')).toBeNull();
  });
});

describe('audio.levels rejection texts', () => {
  const t = (m: unknown) => (rejected(m).error.message);
  it('a bad fromMs and a timeline violation have different, accurate texts', () => {
    expect(t(msg({ fromMs: -1 }))).toBe('audio.levels.fromMs must be an integer >= 0.');
    expect(t(msg({ fromMs: 1.5 }))).toBe('audio.levels.fromMs must be an integer >= 0.');
    expect(new LevelTimeline().add({ fromMs: -5, frameMs: 100, mic: [-30], tab: [-30] }, 0)).toBe('not_int');
    expect(levelsRejectionMessage('order')).toBe('audio.levels.fromMs is before the end of the previous audio.levels message.');
    expect(levelsRejectionMessage('ahead')).toBe('audio.levels.fromMs is too far ahead of the received audio.');
  });
});

describe('echo needs no separate rule', () => {
  it('a tab 15+ dB above the mic is tab via the dominance rule', () => {
    expect(classifyFrame({ mic: -45, tab: -30 })).toBe('tab');
    expect(classifyFrame({ mic: -60, tab: -40 })).toBe('tab');
  });
});

describe('LocalUserTracker hysteresis', () => {
  const root = (id: string) => id;
  const tracker = (rows: Array<[string, 'mic' | 'tab', number]>) => {
    const t = new LocalUserTracker();
    for (const [id, s, ms] of rows) t.add(id, s, ms);
    return t;
  };
  it('keeps the holder unless the challenger leads by >= 10 points', () => {
    // a 85%, b 95%: lead of 10 points -> switch; a 88%, b 95% -> keep a.
    const switchAt10 = tracker([['a', 'mic', 17_000], ['a', 'tab', 3_000], ['b', 'mic', 19_000], ['b', 'tab', 1_000]]);
    expect(switchAt10.candidate(root, 'a')).toBe('b');
    const keep = tracker([['a', 'mic', 17_600], ['a', 'tab', 2_400], ['b', 'mic', 19_000], ['b', 'tab', 1_000]]);
    expect(keep.candidate(root, 'a')).toBe('a');
    expect(keep.candidate(root, null)).toBe('b');
  });
  it('a holder that no longer qualifies is replaced', () => {
    const t = tracker([['a', 'mic', 12_000], ['a', 'tab', 12_000], ['b', 'mic', 25_000]]);
    expect(t.candidate(root, 'a')).toBe('b');
  });
});
