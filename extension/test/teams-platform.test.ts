// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { cleanLabel, isPlausibleName } from '../src/meet/names';
import { teamsAdapter } from '../src/meet/platforms/teams/adapter';
import { namePid, toParticipants } from '../src/meet/roster';
import { loadPlatformFixture, pollHarness } from './platform-helpers';

const load = (name: string) => loadPlatformFixture('teams', name);
const NAMES = ['Ada Example', 'Bora Example', 'Cem Example', 'Dara Example', 'Hasan Example'];

/** Fake getComputedStyle: the ring's ::before is "on" for outlines in this set. */
function ringStyle() {
  const lit = new Set<Element>();
  const getStyle = (el: Element, pseudo?: string) => ({ opacity: lit.has(el) && pseudo === '::before' ? '1' : '0' });
  const outlineOf = (name: string) => document.querySelector(`[data-tid="video-item-container-${name}"] [data-tid="voice-level-stream-outline"]`)!;
  return { lit, getStyle, outlineOf };
}

describe('Teams adapter: call URL', () => {
  it('runs on Teams hosts over https only', () => {
    expect(teamsAdapter.isCallUrl('https://teams.microsoft.com/v2/?meetingjoin=true')).toBe(true);
    expect(teamsAdapter.isCallUrl('https://teams.live.com/v2/')).toBe(true);
    expect(teamsAdapter.isCallUrl('http://teams.microsoft.com/')).toBe(false);
    expect(teamsAdapter.isCallUrl('https://evil.example/teams.microsoft.com')).toBe(false);
    expect(teamsAdapter.isCallUrl('https://meet.google.com/abc-defg-hij')).toBe(false);
  });
});

describe('Teams adapter: roster', () => {
  it('stage grid: names from the tile data-tid, self from myself-video / own display name, opaque name-hash ids', () => {
    load('stage-grid.html');
    const scan = teamsAdapter.scan(document, null);
    const list = toParticipants(scan);
    expect(list.map((p) => p.name)).toEqual(['Hasan Example', 'Ada Example', 'Bora Example', 'Cem Example']); // self first
    expect(list[0]!.isSelf).toBe(true);
    expect(list.filter((p) => p.isSelf)).toHaveLength(1);
    for (const p of list) {
      expect(p.pid).toMatch(/^teams:[0-9a-f]{8}$/);
      expect(NAMES.some((n) => p.pid.includes(n))).toBe(false); // an id, never the name
    }
    expect(list.find((p) => p.name === 'Ada Example')!.pid).toBe(namePid('teams', 'Ada Example', 0));
  });

  it('screen share: the share stream is not a person; thumbnails are named from their aria-label', () => {
    load('screen-share.html');
    const scan = teamsAdapter.scan(document, null);
    expect(toParticipants(scan).map((p) => p.name).sort()).toEqual(['Ada Example', 'Bora Example', 'Cem Example']);
    expect(scan.shareElements).toHaveLength(1);
  });

  it('junk is refused: status lines, placeholders, clocks, machine tokens; a duplicate name stays two people', () => {
    load('junk-names.html');
    const list = toParticipants(teamsAdapter.scan(document, null));
    expect(list.map((p) => p.name)).toEqual(['Ada Example', 'Bora Example', 'Bora Example']);
    expect(new Set(list.map((p) => p.pid)).size).toBe(3);
    expect(list[2]!.pid).toBe(namePid('teams', 'Bora Example', 1));
  });

  it('people pane: a person without a tile is found, the same person on tile and row is one, "(You)" marks self', () => {
    load('roster-pane.html');
    const scan = teamsAdapter.scan(document, null);
    const list = toParticipants(scan);
    expect(list.map((p) => p.name).sort()).toEqual(['Ada Example', 'Dara Example', 'Hasan Example']);
    expect(scan.people.find((p) => p.name === 'Dara Example')!.hasTile).toBe(false);
    expect(scan.people.find((p) => p.name === 'Ada Example')!.elements).toHaveLength(2);
    expect(list.find((p) => p.isSelf)!.name).toBe('Hasan Example');
  });

  it('empty page: no people', () => {
    document.body.innerHTML = '';
    expect(teamsAdapter.scan(document, null)).toMatchObject({ people: [], selfPid: null });
  });
});

describe('Teams adapter: speaking ring', () => {
  it('start and stop follow the ring, debounced, with the signal times; self has no ring', () => {
    load('stage-grid.html');
    const ring = ringStyle();
    const h = pollHarness(teamsAdapter, ring.getStyle);
    h.run(1000);
    expect(h.edges).toEqual([]);
    ring.lit.add(ring.outlineOf('Ada Example'));
    const ada = namePid('teams', 'Ada Example', 0);
    h.run(1000);
    expect(h.startsOf(ada)).toHaveLength(1);
    expect(h.stopsOf(ada)).toHaveLength(0);
    ring.lit.delete(ring.outlineOf('Ada Example'));
    h.run(1000);
    expect(h.stopsOf(ada)).toHaveLength(1);
    expect(h.logs.some((l) => l.includes('via=ring'))).toBe(true);
    expect(h.roster.at(-1)!.map((p) => p.name)).toContain('Ada Example');
  });

  it('a one-poll blip is not a start; two speakers are two intervals', () => {
    load('stage-grid.html');
    const ring = ringStyle();
    const h = pollHarness(teamsAdapter, ring.getStyle);
    h.run(1000);
    ring.lit.add(ring.outlineOf('Cem Example'));
    h.run(200);
    ring.lit.clear();
    h.run(1000);
    expect(h.edges).toEqual([]);
    ring.lit.add(ring.outlineOf('Ada Example'));
    ring.lit.add(ring.outlineOf('Bora Example'));
    h.run(1000);
    expect(h.edges.filter((e) => e.speaking)).toHaveLength(2);
  });

  it('every tile lit at once is a layout glitch, not speech', () => {
    load('stage-grid.html');
    const ring = ringStyle();
    const h = pollHarness(teamsAdapter, ring.getStyle);
    h.run(1000);
    for (const n of ['Ada Example', 'Bora Example', 'Cem Example']) ring.lit.add(ring.outlineOf(n));
    h.run(6000);
    expect(h.edges).toEqual([]);
  });

  it('presence of the outline alone means nothing (opacity 0 everywhere)', () => {
    load('stage-grid.html');
    const h = pollHarness(teamsAdapter, ringStyle().getStyle);
    h.run(5000);
    expect(h.edges).toEqual([]);
  });

  it('thumbnails during a screen share still produce speaking (outline sits in the tile)', () => {
    load('screen-share.html');
    const lit = new Set<Element>();
    const getStyle = (el: Element, p?: string) => ({ opacity: lit.has(el) && p === '::before' ? '1' : '0' });
    const h = pollHarness(teamsAdapter, getStyle);
    h.run(1000);
    lit.add(document.querySelectorAll('.thumb [data-tid="voice-level-stream-outline"]')[0]!);
    h.run(1000);
    expect(h.startsOf(namePid('teams', 'Bora Example', 0))).toHaveLength(1);
  });

  it('an unreadable style (throws) means no signal, never an exception', () => {
    load('stage-grid.html');
    const h = pollHarness(teamsAdapter, () => {
      throw new Error('no style');
    });
    expect(() => h.run(1000)).not.toThrow();
    expect(h.edges).toEqual([]);
  });

  it('leaving closes the interval; names never reach logs', () => {
    const spies = (['log', 'debug', 'info', 'warn', 'error'] as const).map((k) => vi.spyOn(console, k));
    load('stage-grid.html');
    const ring = ringStyle();
    const h = pollHarness(teamsAdapter, ring.getStyle);
    h.run(1000);
    ring.lit.add(ring.outlineOf('Ada Example'));
    h.run(1000);
    document.querySelector('[data-tid="video-item-container-Ada Example"]')!.remove();
    h.run(3000);
    expect(h.stopsOf(namePid('teams', 'Ada Example', 0))).toHaveLength(1);
    const text = [...h.logs, ...spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' ')))].join('\n');
    for (const n of [...NAMES, 'Example']) expect(text).not.toContain(n);
    spies.forEach((s) => s.mockRestore());
  });
});

describe('name helpers', () => {
  it('cleanLabel strips self suffixes and flags bare labels', () => {
    expect(cleanLabel('Hasan Example (You)')).toMatchObject({ name: 'Hasan Example', selfSuffix: true });
    expect(cleanLabel('Hasan Example (Host, me)')).toMatchObject({ name: 'Hasan Example', selfSuffix: true });
    expect(cleanLabel('You')).toMatchObject({ bareLabel: true });
  });
  it('isPlausibleName', () => {
    for (const bad of ['mic_off', '12:04', 'video-stream-2', 'videoTile', 'Unknown user', '42']) expect(isPlausibleName(bad), bad).toBe(false);
    for (const ok of ['Ada Example', 'Anne-Marie', 'Jean-Luc Picard', 'Ömer Çelik']) expect(isPlausibleName(ok), ok).toBe(true);
  });
});
