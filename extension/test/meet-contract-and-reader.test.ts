// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_NAME_LENGTH,
  MAX_PARTICIPANTS,
  isMeetCallUrl,
  isMeetSignalEnvelope,
  sanitizeName,
  sanitizePid,
  shortPid,
} from '../src/meet/contract';
import { cleanName, scanRoster } from '../src/meet/platforms/meet/reader';
import { toParticipants } from '../src/meet/roster';
import { addTile, load, pidOfDevice, tile } from './meet-helpers';

describe('contract helpers', () => {
  it('sanitizeName strips control, bidi and zero-width characters, collapses spaces and trims', () => {
    expect(sanitizeName('  Ada‮ Exam​ple\u0000 \n\t ')).toBe('Ada Example');
    expect(sanitizeName('⁦Bora⁩‏')).toBe('Bora');
    expect(sanitizeName(null)).toBe('');
    expect(sanitizeName('‮​')).toBe('');
  });

  it('sanitizeName caps at 80 characters without cutting a surrogate pair', () => {
    const long = 'a'.repeat(200);
    expect(Array.from(sanitizeName(long))).toHaveLength(MAX_NAME_LENGTH);
    const emoji = '😀'.repeat(100);
    const cut = sanitizeName(emoji);
    expect(Array.from(cut)).toHaveLength(MAX_NAME_LENGTH);
    expect(cut).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });

  it('sanitizePid keeps opaque ids and rejects empty or oversized ones', () => {
    expect(sanitizePid(' spaces/AAA/devices/12 ')).toBe('spaces/AAA/devices/12');
    expect(sanitizePid('')).toBeNull();
    expect(sanitizePid('x'.repeat(129))).toBeNull();
    expect(sanitizePid(undefined)).toBeNull();
  });

  it('recognises only call URLs', () => {
    expect(isMeetCallUrl('https://meet.google.com/abc-defg-hij')).toBe(true);
    expect(isMeetCallUrl('https://meet.google.com/abc-defg-hij?authuser=1')).toBe(true);
    expect(isMeetCallUrl('https://meet.google.com/')).toBe(false);
    expect(isMeetCallUrl('https://meet.google.com/landing')).toBe(false);
    expect(isMeetCallUrl('https://meet.google.com/lookup/abc')).toBe(false);
    expect(isMeetCallUrl('http://meet.google.com/abc-defg-hij')).toBe(false);
    expect(isMeetCallUrl('https://evil.example/abc-defg-hij')).toBe(false);
    expect(isMeetCallUrl('not a url')).toBe(false);
  });

  it('shortPid shows only the tail', () => {
    expect(shortPid('spaces/AAA/devices/101')).toBe('…/101');
    expect(shortPid('teams:0a1b2c3d')).toBe('…2c3d');
    expect(shortPid('abc')).toBe('abc');
    expect(shortPid('teams:0a1b2c3d')).not.toContain('0a1b');
  });

  it('validates the runtime envelope shape', () => {
    expect(isMeetSignalEnvelope({ target: 'offscreen', type: 'speakers.signal', signal: { kind: 'speaking', platform: 'teams', events: [] } })).toBe(true);
    expect(isMeetSignalEnvelope({ target: 'offscreen', type: 'speakers.signal', signal: { kind: 'speaking', platform: 'skype', events: [] } })).toBe(false);
    expect(isMeetSignalEnvelope({ target: 'offscreen', type: 'speakers.signal', signal: { kind: 'other' } })).toBe(false);
    expect(isMeetSignalEnvelope({ target: 'offscreen', type: 'offscreen.start' })).toBe(false);
    expect(isMeetSignalEnvelope(null)).toBe(false);
  });
});

describe('cleanName', () => {
  it('strips a trailing (You), flags bare labels, rejects junk', () => {
    expect(cleanName('Ada Example (You)')).toMatchObject({ name: 'Ada Example', selfSuffix: true, bareLabel: false });
    expect(cleanName('You')).toMatchObject({ name: 'You', bareLabel: true });
    expect(cleanName('Siz')).toMatchObject({ bareLabel: true });
    expect(cleanName('spaces/AAA/devices/12').name).toBeNull();
    expect(cleanName('Google Participant (123)').name).toBeNull();
    expect(cleanName('   ').name).toBeNull();
  });
});

describe('scanRoster on Meet DOM shapes', () => {
  beforeEach(() => {
    document.body.innerHTML = '';
  });

  it('grid: four people, the icon ligature span is not a name, the self tile is found by its self-only controls', () => {
    load('grid-meter.html');
    const scan = scanRoster(document);
    expect(scan.people.map((p) => p.pid).sort()).toEqual([100, 101, 102, 103].map(pidOfDevice));
    expect(scan.selfPid).toBe(pidOfDevice(100));
    const list = toParticipants(scan);
    expect(list[0]).toEqual({ pid: pidOfDevice(100), name: 'You', isSelf: true }); // self first
    expect(list.map((p) => p.name)).toEqual(['You', 'Ada Example', 'Bora Example', 'Cem Example']);
    expect(list.some((p) => p.name === 'devices')).toBe(false);
  });

  it('works without any jsname (leaf-meter shape)', () => {
    load('grid-leaf-meter.html');
    const list = toParticipants(scanRoster(document));
    expect(list).toHaveLength(4);
    expect(list.filter((p) => p.isSelf).map((p) => p.pid)).toEqual([pidOfDevice(100)]);
  });

  it('spotlight and filmstrip: the same person on two tiles is one participant', () => {
    load('spotlight-sidebar.html');
    const scan = scanRoster(document);
    expect(scan.people).toHaveLength(3);
    expect(scan.people.find((p) => p.pid === pidOfDevice(101))?.elements).toHaveLength(2);
  });

  it('presentation: the screen-share tile and a "(Presenting)" tile are not people', () => {
    load('presentation.html');
    const scan = scanRoster(document);
    expect(toParticipants(scan).map((p) => p.name)).toEqual(['You', 'Ada Example', 'Bora Example']);
    expect(scan.shareElements.length).toBeGreaterThanOrEqual(2);
    // Ada's camera tile is kept; the presentation element is the one with the foreign media id.
    const ada = scan.people.find((p) => p.pid === pidOfDevice(101))!;
    expect(ada.elements).toHaveLength(1);
    expect(ada.elements[0]!.getAttribute('data-tile-media-id')).toBe(pidOfDevice(101));
  });

  it('a lone tile whose media id differs is still a person (cannot tell it from a share)', () => {
    document.body.innerHTML =
      '<div data-participant-id="p1" data-tile-media-id="other"><span class="notranslate">Ada Example</span></div>';
    expect(toParticipants(scanRoster(document)).map((p) => p.name)).toEqual(['Ada Example']);
  });

  it('People list: a person who is only in the list is still found, the real name beats "You", duplicates by name are dropped', () => {
    load('people-list.html');
    const scan = scanRoster(document);
    const list = toParticipants(scan);
    expect(list.map((p) => p.name).sort()).toEqual(['Ada Example', 'Dara Example', 'Hasan Example']);
    expect(list.find((p) => p.name === 'Hasan Example')).toMatchObject({ isSelf: true, pid: pidOfDevice(100) });
    expect(scan.people.some((p) => p.pid === 'list-row-9')).toBe(false);
    expect(scan.people.find((p) => p.pid === pidOfDevice(104))?.hasTile).toBe(false);
  });

  it('older build: self from data-self-name, names from the obfuscated name class', () => {
    load('legacy-classes.html');
    const scan = scanRoster(document);
    expect(scan.selfPid).toBe(pidOfDevice(100));
    expect(toParticipants(scan).map((p) => p.name)).toEqual(['Hasan Example', 'Ada Example', 'Bora Example']);
  });

  it('self is fail-closed: two candidates for one strategy mean nobody is self; the previous self is kept if it still exists', () => {
    load('grid-meter.html');
    tile(101).insertAdjacentHTML('beforeend', '<button jsname="nsKqzb"></button>');
    // The next strategy (the "You" label) would still pick one person: that is fine, and tested here first.
    expect(scanRoster(document).selfPid).toBe(pidOfDevice(100));
    tile(100).querySelector('span.notranslate')!.textContent = 'Hasan Example';
    const ambiguous = scanRoster(document);
    expect(ambiguous.selfPid).toBeNull();
    expect(toParticipants(ambiguous).some((p) => p.isSelf)).toBe(false);
    expect(scanRoster(document, pidOfDevice(100)).selfPid).toBe(pidOfDevice(100));
    expect(scanRoster(document, 'gone').selfPid).toBeNull();
  });

  it('renamed tile: the new name is read on the next scan', () => {
    load('grid-meter.html');
    tile(102).querySelector('span.notranslate')!.textContent = 'Bora Renamed';
    expect(toParticipants(scanRoster(document)).map((p) => p.name)).toContain('Bora Renamed');
  });

  it('tile without a readable name is not a participant; junk ids are never names', () => {
    document.body.innerHTML = `
      <div data-participant-id="p1" data-tile-media-id="p1"><span class="notranslate">spaces/AAA/devices/9</span></div>
      <div data-participant-id="p2" data-tile-media-id="p2"></div>
      <div data-participant-id="p3" data-tile-media-id="p3"><span class="notranslate">Ada Example</span></div>`;
    expect(toParticipants(scanRoster(document)).map((p) => p.pid)).toEqual(['p3']);
  });

  it('at most 50 participants, self kept', () => {
    load('grid-meter.html');
    for (let i = 200; i < 260; i++) addTile(i, `Person ${i}`);
    const list = toParticipants(scanRoster(document));
    expect(list).toHaveLength(MAX_PARTICIPANTS);
    expect(list[0]!.isSelf).toBe(true);
  });

  it('names with control and bidi characters are cleaned before they leave the reader', () => {
    document.body.innerHTML = `<div data-participant-id="p1" data-tile-media-id="p1"><span class="notranslate">‮Ada\u0007 Example​</span></div>`;
    expect(toParticipants(scanRoster(document))[0]!.name).toBe('Ada Example');
  });

  it('an empty page is no signal: no people, no self', () => {
    const scan = scanRoster(document);
    expect(scan.people).toEqual([]);
    expect(scan.selfPid).toBeNull();
  });
});
