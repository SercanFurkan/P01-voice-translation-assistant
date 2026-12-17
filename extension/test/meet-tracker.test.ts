// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ChurnTracker } from '../src/meet/platforms/meet/churn';
import type { MeetParticipant, SpeakingEdge } from '../src/meet/contract';
import { RosterDebouncer, SpeakingDebouncer } from '../src/meet/debounce';
import { meetAdapter } from '../src/meet/platforms/meet/adapter';
import { MeetTracker } from '../src/meet/tracker';
import { NAMES, addTile, fakeObserver, load, pidOfDevice, tile } from './meet-helpers';

const T0 = 1_000_000;

function harness(fixtureName: string | null) {
  document.body.innerHTML = '';
  if (fixtureName) load(fixtureName);
  let t = T0;
  const roster: Array<{ participants: MeetParticipant[]; at: number }> = [];
  const edges: SpeakingEdge[] = [];
  const logs: string[] = [];
  const obs = fakeObserver();
  const tracker = new MeetTracker({
    adapter: meetAdapter,
    root: document,
    now: () => t,
    onParticipants: (participants, at) => roster.push({ participants, at }),
    onSpeaking: (e) => edges.push(...e),
    log: (l) => logs.push(l),
    createObserver: obs.create,
  });
  tracker.start();
  const h = {
    tracker,
    roster,
    edges,
    logs,
    get now() {
      return t;
    },
    /** Advance the clock in 100 ms steps; `bursts` are elements whose class "animates" every step; tick every 200 ms. */
    run(ms: number, bursts: Element[] = []) {
      for (let i = 0; i < ms / 100; i++) {
        t += 100;
        for (const el of bursts) obs.mutate(el);
        if (i % 2 === 1) tracker.tick();
      }
    },
    mutate: obs.mutate,
    startsOf: (n: number) => edges.filter((e) => e.pid === pidOfDevice(n) && e.speaking),
    stopsOf: (n: number) => edges.filter((e) => e.pid === pidOfDevice(n) && !e.speaking),
  };
  return h;
}

const meterOf = (n: number) => tile(n).querySelector('[jsname="QgSmzd"] .Hj1YDf, [jsname="QgSmzd"] .m, [jsname="QgSmzd"]')!;
const leafOf = (n: number) => tile(n).querySelector('.meter')!;

describe('MeetTracker: roster', () => {
  it('sends the roster once it is stable for 500 ms (full replace), self first', () => {
    const h = harness('grid-meter.html');
    h.tracker.tick();
    expect(h.roster).toHaveLength(0); // still inside the debounce window
    h.run(600);
    expect(h.roster).toHaveLength(1);
    expect(h.roster[0]!.participants.map((p) => p.isSelf)).toEqual([true, false, false, false]);
    h.run(2000);
    expect(h.roster).toHaveLength(1); // unchanged: nothing more
  });

  it('a change that flips back inside 500 ms is never sent', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    const el = addTile(105, 'Eda Example');
    h.run(200);
    el.remove();
    h.run(2000);
    expect(h.roster).toHaveLength(1);
  });

  it('join and leave: roster follows, a speaking leaver is closed', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    const eda = addTile(105, 'Eda Example');
    h.run(800);
    expect(h.roster).toHaveLength(2);
    expect(h.roster[1]!.participants.map((p) => p.name)).toContain('Eda Example');
    h.run(1000, [eda.querySelector('.m')!]); // Eda speaks
    expect(h.startsOf(105)).toHaveLength(1);
    eda.remove();
    h.run(2000);
    expect(h.stopsOf(105)).toHaveLength(1);
    expect(h.roster.at(-1)!.participants.map((p) => p.pid)).not.toContain(pidOfDevice(105));
  });

  it('rename: the new roster is sent', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    tile(102).querySelector('span.notranslate')!.textContent = 'Bora Renamed';
    h.run(800);
    expect(h.roster.at(-1)!.participants.map((p) => p.name)).toContain('Bora Renamed');
  });

  it('no Meet signal at all: nothing is emitted and the status says so', () => {
    const h = harness(null);
    h.run(3000);
    expect(h.roster).toEqual([]);
    expect(h.edges).toEqual([]);
    expect(h.tracker.status()).toMatchObject({ participants: 0, speaking: [], signalAgeMs: null });
  });

  it('a DOM that throws never throws into the caller', () => {
    const h = harness('grid-meter.html');
    const spy = vi.spyOn(document, 'querySelectorAll').mockImplementation(() => {
      throw new Error('boom');
    });
    expect(() => h.tracker.tick()).not.toThrow();
    spy.mockRestore();
    expect(h.logs.some((l) => l.startsWith('tick failed'))).toBe(true);
  });
});

describe('MeetTracker: speaking strategies', () => {
  it('meter (jsname) churn: start at the first mutation, stop at the last, debounced', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    const start = h.now;
    h.run(2000, [meterOf(101)]);
    expect(h.startsOf(101)).toHaveLength(1);
    expect(h.startsOf(101)[0]!.at).toBeGreaterThanOrEqual(start);
    expect(h.startsOf(101)[0]!.at).toBeLessThan(start + 500);
    expect(h.stopsOf(101)).toHaveLength(0);
    const lastMutation = h.now;
    h.run(300); // short silence: not a stop yet
    expect(h.stopsOf(101)).toHaveLength(0);
    h.run(1500);
    expect(h.stopsOf(101)).toHaveLength(1);
    expect(h.stopsOf(101)[0]!.at).toBe(lastMutation);
    expect(h.logs.some((l) => l.includes('via=meter'))).toBe(true);
  });

  it('flicker: a single mutation, or two bursts with a gap shorter than the stop debounce, do not toggle', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    h.mutate(meterOf(102));
    h.run(2000);
    expect(h.edges).toEqual([]); // one mutation never reaches the 2-in-600ms bar
    h.run(1000, [meterOf(103)]);
    h.run(300);
    h.run(1000, [meterOf(103)]);
    h.run(2000);
    expect(h.startsOf(103)).toHaveLength(1);
    expect(h.stopsOf(103)).toHaveLength(1);
  });

  it('two people at once are two independent intervals', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    h.run(1000, [meterOf(101), meterOf(102)]);
    h.run(2000);
    expect(h.startsOf(101)).toHaveLength(1);
    expect(h.startsOf(102)).toHaveLength(1);
    expect(h.stopsOf(101)).toHaveLength(1);
    expect(h.stopsOf(102)).toHaveLength(1);
  });

  it('the self tile speaks too (isSelf is in the roster)', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    h.run(1000, [meterOf(100)]);
    expect(h.startsOf(100)).toHaveLength(1);
    expect(h.roster[0]!.participants.find((p) => p.pid === pidOfDevice(100))!.isSelf).toBe(true);
  });

  it('leaf meter (no jsname): ≥3 class mutations in 600 ms; a hover ripple with 2 does not count', () => {
    const h = harness('grid-leaf-meter.html');
    h.run(1000);
    const ripple = tile(102).querySelector('.ripple')!;
    h.run(200, [ripple]); // 2 mutations
    h.run(1500);
    expect(h.edges).toEqual([]);
    h.run(1500, [leafOf(101)]);
    expect(h.startsOf(101)).toHaveLength(1);
    expect(h.logs.some((l) => l.includes('via=leaf'))).toBe(true);
    h.run(2000);
    expect(h.stopsOf(101)).toHaveLength(1);
  });

  it('spotlight: speaking is attributed to the person, even when they sit on two tiles', () => {
    const h = harness('spotlight-sidebar.html');
    h.run(1000);
    const filmstripMeter = document.querySelectorAll('[data-participant-id="spaces/AAA/devices/101"] .m')[1]!;
    h.run(1500, [filmstripMeter]);
    expect(h.startsOf(101)).toHaveLength(1);
  });

  it('screen-share tile churn is not speech', () => {
    const h = harness('presentation.html');
    h.run(1000);
    const share = document.querySelector('.leafshare')!;
    h.run(2000, [share]);
    expect(h.edges).toEqual([]);
    // The presenter's camera tile still works.
    h.run(1500, [document.querySelector(`[data-tile-media-id="${pidOfDevice(101)}"] .m`)!]);
    expect(h.startsOf(101)).toHaveLength(1);
  });

  it('explicit attributes: data-is-speaking, data-audio-level and aria-label', () => {
    const h = harness('explicit-attrs.html');
    h.run(1000);
    tile(101).setAttribute('data-is-speaking', 'true');
    tile(102).querySelector('[data-audio-level]')!.setAttribute('data-audio-level', '0.4');
    tile(103).querySelector('[aria-label]')!.setAttribute('aria-label', 'Cem Example is speaking');
    h.run(1000);
    for (const n of [101, 102, 103]) expect(h.startsOf(n), `device ${n}`).toHaveLength(1);
    expect(h.startsOf(104)).toHaveLength(0);
    tile(101).setAttribute('data-is-speaking', 'false');
    h.run(1000);
    expect(h.stopsOf(101)).toHaveLength(1);
  });

  it('fallback: known obfuscated class works only until a primary signal proved itself', () => {
    const h = harness('legacy-classes.html');
    h.run(1000);
    tile(102).classList.add('Oaajhc');
    h.run(1000);
    expect(h.startsOf(102)).toHaveLength(1);
    tile(102).classList.remove('Oaajhc');
    h.run(1500);
    expect(h.stopsOf(102)).toHaveLength(1);
    // A primary signal appears (meter churn on Ada): fallbacks are off from now on.
    h.run(1000, [meterOf(101)]);
    expect(h.startsOf(101)).toHaveLength(1);
    h.run(2000);
    tile(102).classList.add('Oaajhc');
    h.run(1500);
    expect(h.startsOf(102)).toHaveLength(1); // still the first one only
  });

  it('fallback: the meter losing its silent class counts, because other meters still carry it (calibration)', () => {
    const h = harness('legacy-classes.html');
    h.run(1000);
    tile(101).querySelector('[jsname="QgSmzd"]')!.classList.remove('gjg47c');
    h.run(1000);
    expect(h.startsOf(101)).toHaveLength(1);
  });

  it('fallback: a burst anywhere in a tile counts only with ≥4 mutations, and only for one person', () => {
    const h = harness('legacy-classes.html');
    h.run(1000);
    const name = tile(102).querySelector('.zWGUib')!;
    h.run(300, [name]); // 3 mutations
    h.run(1500);
    expect(h.edges).toEqual([]);
    h.run(1000, [name]);
    expect(h.startsOf(102)).toHaveLength(1);
  });

  it('a layout-wide burst (every tile at once) is held, then ignored: no speech edges', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    h.run(1500, [101, 102, 103, 100].map(meterOf));
    expect(h.edges).toEqual([]);
    h.run(3000, [101, 102, 103, 100].map(meterOf));
    expect(h.edges).toEqual([]);
  });

  it('stop() closes every open interval at the current time', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    h.run(1000, [meterOf(101)]);
    expect(h.stopsOf(101)).toHaveLength(0);
    h.tracker.stop();
    expect(h.stopsOf(101)).toEqual([{ pid: pidOfDevice(101), speaking: false, at: h.now }]);
  });

  it('resync() re-emits a start for who speaks now (a new consumer) and the roster again', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    h.run(1000, [meterOf(102)]);
    const before = h.edges.length;
    h.tracker.resync();
    expect(h.edges.slice(before)).toEqual([{ pid: pidOfDevice(102), speaking: true, at: h.now }]);
    h.run(400, [meterOf(102)]);
    expect(h.roster.length).toBe(2);
  });

  it('status names who is speaking (for the panel, on this device only)', () => {
    const h = harness('grid-meter.html');
    h.run(1000);
    h.run(1000, [meterOf(103)]);
    const s = h.tracker.status();
    expect(s.participants).toBe(4);
    expect(s.speaking).toEqual(['Cem Example']);
    expect(s.strategies).toContain('meter');
    expect(s.signalAgeMs).toBeLessThan(500);
  });
});

describe('privacy: names never reach logs', () => {
  it('debug lines and console output carry ids and strategies only', () => {
    const consoleSpies = (['log', 'debug', 'info', 'warn', 'error'] as const).map((k) => vi.spyOn(console, k));
    const h = harness('grid-meter.html');
    h.run(1000);
    h.run(1500, [meterOf(101), meterOf(103)]);
    h.run(2000);
    addTile(105, 'Eda Example');
    h.run(1000);
    expect(h.logs.length).toBeGreaterThan(0);
    const everything = [...h.logs, ...consoleSpies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' ')))].join('\n');
    for (const name of [...NAMES, 'Eda Example', 'Example']) expect(everything).not.toContain(name);
    consoleSpies.forEach((s) => s.mockRestore());
  });
});

describe('ChurnTracker', () => {
  beforeEach(() => {
    document.body.innerHTML = '<div id="a"></div><div id="b" jsname="QgSmzd"><div id="c"></div></div>';
  });

  it('counts per element: bursts on different elements do not add up', () => {
    const c = new ChurnTracker();
    const a = document.getElementById('a')!;
    const b = document.createElement('div');
    document.body.append(b);
    for (const t of [10, 20]) {
      c.note(a, 'p', T0 + t);
      c.note(b, 'p', T0 + t);
    }
    expect(c.leafActive(T0 + 100).size).toBe(0); // 2 + 2, never 3 on one element
    c.note(a, 'p', T0 + 30);
    expect([...c.leafActive(T0 + 100).keys()]).toEqual(['p']);
  });

  it('forget() and prune() drop state', () => {
    const c = new ChurnTracker();
    const a = document.getElementById('a')!;
    for (const t of [1, 2, 3, 4]) c.note(a, 'p', T0 + t);
    c.forget('p');
    expect(c.leafActive(T0 + 10).size + c.tileActive(T0 + 10).size).toBe(0);
    c.note(a, 'q', T0);
    c.prune(T0 + 60_000);
    expect(c.leafActive(T0 + 60_000).size).toBe(0);
  });
});

describe('debouncers', () => {
  it('SpeakingDebouncer: start needs ≥150 ms of signal, stop ≥400 ms of silence, edge times are the signal times', () => {
    const d = new SpeakingDebouncer();
    const raw = (since: number, last: number) => new Map([['p', { since, last }]]);
    expect(d.update(1000, raw(900, 1000))).toEqual([]);
    expect(d.update(1100, raw(900, 1100))).toEqual([]); // 100 ms < 150
    expect(d.update(1200, raw(900, 1200))).toEqual([{ pid: 'p', speaking: true, at: 900 }]);
    expect(d.update(1300, new Map())).toEqual([]);
    expect(d.update(1600, new Map())).toEqual([]);
    expect(d.update(1700, new Map())).toEqual([{ pid: 'p', speaking: false, at: 1200 }]);
    expect(d.speakingNow).toEqual([]);
  });

  it('SpeakingDebouncer: a blip resets the pending start; closeAll and drop close open intervals', () => {
    const d = new SpeakingDebouncer();
    const on = new Map([['p', { since: 1000, last: 1000 }]]);
    d.update(1000, on);
    d.update(1100, new Map());
    expect(d.update(1200, on)).toEqual([]); // restarted its pending window
    d.update(1300, on);
    expect(d.update(1400, on)).toHaveLength(1);
    expect(d.closeAll(2000)).toEqual([{ pid: 'p', speaking: false, at: 2000 }]);
    d.update(3000, on);
    d.update(3200, on);
    expect(d.drop('p', 3300)).toHaveLength(1);
  });

  it('RosterDebouncer: sends after 500 ms of stability, once, and again after reset()', () => {
    const r = new RosterDebouncer();
    const a: MeetParticipant[] = [{ pid: 'p', name: 'A', isSelf: false }];
    expect(r.update(0, a)).toBeNull();
    expect(r.update(400, a)).toBeNull();
    expect(r.update(500, a)).toEqual(a);
    expect(r.update(2000, [...a])).toBeNull();
    r.reset();
    expect(r.update(2100, a)).toEqual(a);
    expect(r.update(2200, [])).toBeNull();
    expect(r.update(2700, [])).toEqual([]); // everyone left: full replace with an empty roster
  });
});
