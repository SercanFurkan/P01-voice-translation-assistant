// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { shortPid } from '../src/meet/contract';
import { teamsAdapter } from '../src/meet/platforms/teams/adapter';
import { currentPidSalt, namePid, setPidSalt } from '../src/meet/roster';
import { loadPlatformFixture, pollHarness } from './platform-helpers';

/* ---- salted name-derived ids ---- */

describe('name-derived ids are salted', () => {
  afterEach(() => setPidSalt(null));

  function unsalted(name: string): string {
    let h = 0x811c9dc5;
    for (let i = 0; i < name.length; i++) {
      h ^= name.charCodeAt(i);
      h = Math.imul(h, 0x01000193) >>> 0;
    }
    return h.toString(16).padStart(8, '0');
  }

  it('is not the plain hash of the name, and a different salt gives a different id', () => {
    setPidSalt('salt-a');
    const a = namePid('teams', 'Ada Example', 0);
    expect(a).not.toBe(`teams:${unsalted('ada example')}`);
    expect(namePid('teams', 'Ada Example', 0)).toBe(a); // stable within one page load
    setPidSalt('salt-b');
    expect(namePid('teams', 'Ada Example', 0)).not.toBe(a);
  });

  it('the default salt is random per load (reset gives a new one) and long enough to resist a name list', () => {
    setPidSalt(null);
    const first = currentPidSalt();
    setPidSalt(null);
    const second = currentPidSalt();
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[0-9a-f]{24}$/);
  });

  it('same name twice still gets two ids; the id never contains the name', () => {
    setPidSalt('s');
    const a = namePid('zoom', 'Ada Example', 0);
    const b = namePid('zoom', 'Ada Example', 1);
    expect(a).not.toBe(b);
    expect(a.toLowerCase()).not.toContain('ada');
  });

  it('debug logs hold only a short tail of an id, never a whole name-derived hash', () => {
    loadPlatformFixture('teams', 'stage-grid.html');
    const lit = new Set<Element>();
    const getStyle = (el: Element, p?: string) => ({ opacity: lit.has(el) && p === '::before' ? '1' : '0' });
    const h = pollHarness(teamsAdapter, getStyle);
    h.run(1000);
    lit.add(document.querySelector('[data-tid="video-item-container-Ada Example"] [data-tid="voice-level-stream-outline"]')!);
    h.run(1000);
    const ada = namePid('teams', 'Ada Example', 0);
    const hash = ada.slice('teams:'.length);
    const text = h.logs.join('\n');
    expect(text).toContain(shortPid(ada)); // the tail is there for debugging
    expect(text).not.toContain(hash);
    expect(text).not.toContain(ada);
    // the roster itself (what goes on the wire) still carries the full id
    expect(h.roster.at(-1)!.some((p) => p.pid === ada)).toBe(true);
  });
});
