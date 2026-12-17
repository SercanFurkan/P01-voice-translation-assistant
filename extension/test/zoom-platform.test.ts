// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { zoomAdapter } from '../src/meet/platforms/zoom/adapter';
import { namePid, toParticipants } from '../src/meet/roster';
import { loadPlatformFixture, pollHarness } from './platform-helpers';

const load = (name: string) => loadPlatformFixture('zoom', name);
const pid = (name: string, n = 0) => namePid('zoom', name, n);

describe('Zoom adapter: call URL', () => {
  it('web client call pages only', () => {
    expect(zoomAdapter.isCallUrl('https://app.zoom.us/wc/123456789/join?pwd=x')).toBe(true);
    expect(zoomAdapter.isCallUrl('https://app.zoom.us/wc/123456789/start')).toBe(true);
    expect(zoomAdapter.isCallUrl('https://app.zoom.us/')).toBe(false);
    expect(zoomAdapter.isCallUrl('https://app.zoom.us/wc/')).toBe(false);
    expect(zoomAdapter.isCallUrl('http://app.zoom.us/wc/123/join')).toBe(false);
    expect(zoomAdapter.isCallUrl('https://zoom.us.evil.example/wc/123/join')).toBe(false);
    expect(zoomAdapter.isCallUrl('https://teams.microsoft.com/wc/1/2')).toBe(false);
  });
});

describe('Zoom adapter: roster', () => {
  it('speaker view: one person per thumbnail frame; the large tile repeating the speaker is not a second person', () => {
    load('speaker-view.html');
    const scan = zoomAdapter.scan(document, null);
    const list = toParticipants(scan);
    expect(list.map((p) => p.name).sort()).toEqual(['Ada Example', 'Bora Example', 'Cem Example', 'Hasan Example']);
    expect(list.every((p) => /^zoom:[0-9a-f]{8}$/.test(p.pid))).toBe(true);
    expect(list.some((p) => p.isSelf)).toBe(false); // no self marker in this view: nobody is guessed
    expect(scan.mirrorName).toBe('Ada Example');
  });

  it('gallery: the Zoom user id (video-player node-id) is the participant id when present', () => {
    load('gallery.html');
    const list = toParticipants(zoomAdapter.scan(document, null));
    expect(list.map((p) => p.pid)).toEqual(['zoom:16778240', 'zoom:16779264', 'zoom:16780288']);
  });

  it('participants pane: self from the "(Host, me)" row, a person only in the pane is found, tile+row = one person', () => {
    load('participants-pane.html');
    const scan = zoomAdapter.scan(document, null);
    const list = toParticipants(scan);
    expect(list.map((p) => p.name).sort()).toEqual(['Ada Example', 'Dara Example', 'Hasan Example']);
    expect(list.find((p) => p.isSelf)).toMatchObject({ name: 'Hasan Example' });
    expect(scan.people.find((p) => p.name === 'Dara Example')!.hasTile).toBe(false);
    expect(scan.people.find((p) => p.name === 'Ada Example')!.elements).toHaveLength(2);
  });

  it('share view: the share container is not a person', () => {
    load('share-view.html');
    const scan = zoomAdapter.scan(document, null);
    expect(toParticipants(scan).map((p) => p.name).sort()).toEqual(['Ada Example', 'Bora Example']);
    expect(scan.shareElements.length).toBeGreaterThan(0);
  });

  it('nested frames do not leak names; status lines, placeholders and icon labels are refused', () => {
    load('nested-and-junk.html');
    expect(toParticipants(zoomAdapter.scan(document, null)).map((p) => p.name).sort()).toEqual(['Ada Example', 'Bora Example']);
  });

  it('a "(Me)" suffix on a tile marks self when nothing stronger exists', () => {
    document.body.innerHTML =
      '<div class="speaker-bar-container__video-frame"><div class="video-avatar__avatar-footer"><span>Hasan Example (Me)</span></div></div>' +
      '<div class="speaker-bar-container__video-frame"><div class="video-avatar__avatar-footer"><span>Ada Example</span></div></div>';
    const list = toParticipants(zoomAdapter.scan(document, null));
    expect(list.find((p) => p.isSelf)).toMatchObject({ name: 'Hasan Example' });
  });

  it('empty page: no people', () => {
    document.body.innerHTML = '';
    expect(zoomAdapter.scan(document, null)).toMatchObject({ people: [], selfPid: null });
  });
});

describe('Zoom adapter: speaking', () => {
  it('the --active frame is the speaker; start and stop are debounced and follow the modifier', () => {
    load('speaker-view.html');
    const h = pollHarness(zoomAdapter);
    h.run(1000);
    expect(h.startsOf(pid('Ada Example'))).toHaveLength(1);
    expect(h.logs.some((l) => l.includes('via=frame'))).toBe(true);
    const bora = document.querySelectorAll('.speaker-bar-container__video-frame')[1]!;
    const ada = document.querySelectorAll('.speaker-bar-container__video-frame')[0]!;
    ada.classList.remove('speaker-bar-container__video-frame--active');
    bora.classList.add('speaker-bar-container__video-frame--active');
    h.run(1500);
    expect(h.stopsOf(pid('Ada Example'))).toHaveLength(1);
    expect(h.startsOf(pid('Bora Example'))).toHaveLength(1);
  });

  it('the participants-pane speaking icon is a second, independent signal', () => {
    load('participants-pane.html');
    const h = pollHarness(zoomAdapter);
    h.run(1000);
    expect(h.startsOf(pid('Ada Example'))).toHaveLength(1);
    expect(h.logs.some((l) => l.includes('rowIcon'))).toBe(true);
    document.querySelector('.participants-icon__voip-speaking-icon')!.remove();
    h.run(1500);
    expect(h.stopsOf(pid('Ada Example'))).toHaveLength(1);
  });

  it('the large tile is a fallback only: it works until a primary signal has been seen, and a stuck name is dropped after 30 s', () => {
    document.body.innerHTML =
      '<div class="speaker-active-container__video-frame"><div class="video-avatar__avatar-footer"><span>Ada Example</span></div></div>' +
      '<div class="speaker-bar-container__video-frame"><div class="video-avatar__avatar-footer"><span>Ada Example</span></div></div>' +
      '<div class="speaker-bar-container__video-frame"><div class="video-avatar__avatar-footer"><span>Bora Example</span></div></div>';
    const h = pollHarness(zoomAdapter);
    h.run(1000);
    expect(h.startsOf(pid('Ada Example'))).toHaveLength(1);
    expect(h.logs.some((l) => l.includes('via=mirror'))).toBe(true);
    h.run(40_000); // Zoom keeps showing Ada in silence: that is not speech
    expect(h.stopsOf(pid('Ada Example'))).toHaveLength(1);
  });

  it('once a primary signal proved itself, the large tile no longer counts', () => {
    load('speaker-view.html');
    const h = pollHarness(zoomAdapter);
    h.run(1000);
    const frames = document.querySelectorAll('.speaker-bar-container__video-frame');
    frames[0]!.classList.remove('speaker-bar-container__video-frame--active');
    h.run(1500);
    expect(h.stopsOf(pid('Ada Example'))).toHaveLength(1);
    // The big tile still shows Ada, but nobody is active: no new start.
    h.run(3000);
    expect(h.startsOf(pid('Ada Example'))).toHaveLength(1);
  });

  it('every frame active at once is a layout glitch, not speech', () => {
    load('speaker-view.html');
    for (const f of Array.from(document.querySelectorAll('.speaker-bar-container__video-frame'))) f.classList.add('speaker-bar-container__video-frame--active');
    const h = pollHarness(zoomAdapter);
    h.run(6000);
    expect(h.edges).toEqual([]);
  });

  it('names never reach logs or the console', () => {
    const spies = (['log', 'debug', 'info', 'warn', 'error'] as const).map((k) => vi.spyOn(console, k));
    load('participants-pane.html');
    const h = pollHarness(zoomAdapter);
    h.run(3000);
    const text = [...h.logs, ...spies.flatMap((s) => s.mock.calls.map((c) => c.map(String).join(' ')))].join('\n');
    for (const n of ['Ada', 'Dara', 'Hasan', 'Example']) expect(text).not.toContain(n);
    spies.forEach((s) => s.mockRestore());
  });
});
