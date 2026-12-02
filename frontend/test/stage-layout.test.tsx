import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act, render, waitFor } from '@testing-library/react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { finalScreenRect, frameStage } from '../src/landing/scene/framing';
import { measureStage, STAGE_TOO_SHORT_QUERY, STAGE_WIDE_QUERY } from '../src/landing/stage-layout';
import type { SceneFactory } from '../src/landing/types';
import { placeScreenSlot } from '../src/landing/use-landing-story';
import LandingPage from '../src/pages/LandingPage';

const env = { wide: true, short: false, coarse: false };

function stubMedia(next: Partial<typeof env> = {}) {
  Object.assign(env, { wide: true, short: false, coarse: false }, next);
  vi.stubGlobal('matchMedia', (query: string) => ({
    get matches() {
      if (query === STAGE_WIDE_QUERY) return env.wide;
      if (query === STAGE_TOO_SHORT_QUERY) return env.short;
      if (query.includes('pointer: coarse')) return env.coarse;
      return query === 'all';
    },
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

/** happy-dom has no layout: give an element fixed offset and client sizes. */
function size(el: Element, sizes: Partial<Record<'offsetTop' | 'offsetHeight' | 'clientWidth' | 'clientHeight', number>>) {
  for (const [key, value] of Object.entries(sizes)) Object.defineProperty(el, key, { value, configurable: true });
}

function renderLanding() {
  const factory = vi.fn<SceneFactory>(async () => ({ setState: () => {}, dispose: () => {} }));
  const view = render(
    <MemoryRouter>
      <LandingPage sceneFactory={factory} />
    </MemoryRouter>,
  );
  const one = (sel: string) => view.container.querySelector<HTMLElement>(sel)!;
  return { factory, one };
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  ScrollTrigger.killAll();
});

describe('stage layout', () => {
  it('reserves the nav and the lead line, and in portrait the card, around the laptop', () => {
    stubMedia();
    const { one } = renderLanding();
    const host = one('.lp-canvas-host');
    size(one('.lp-nav__inner'), { offsetHeight: 76 });
    size(one('[data-story="lead"]'), { offsetTop: 76, offsetHeight: 50 });
    size(one('[data-story="stage-card"]'), { offsetTop: 650, offsetHeight: 160 });
    expect(measureStage(host, 1536, 730)).toMatchObject({ compact: false, top: 76, clearTop: 136, clearBottom: 718 });
    env.wide = false;
    expect(measureStage(host, 390, 844)).toMatchObject({ compact: true, top: 76, clearTop: 136, clearBottom: 640 });
  });

  it('puts the card slot exactly on the projected 3D screen and follows a resize', () => {
    stubMedia();
    const { one } = renderLanding();
    const host = one('.lp-canvas-host');
    const slot = one('.lp-screen-slot');
    expect(slot.contains(one('[data-story="stage-card"]'))).toBe(true);
    size(one('.lp-nav__inner'), { offsetHeight: 76 });
    for (const [width, height] of [[1905, 1030], [1265, 650]] as const) {
      size(host, { clientWidth: width, clientHeight: height });
      placeScreenSlot(host);
      const screen = finalScreenRect(frameStage(measureStage(host, width, height)));
      const px = (name: string) => parseFloat(slot.style.getPropertyValue(name));
      expect(px('--screen-left')).toBeCloseTo(screen.left, 1);
      expect(px('--screen-top')).toBeCloseTo(screen.top, 1);
      expect(px('--screen-width')).toBeCloseTo(screen.right - screen.left, 1);
      expect(px('--screen-height')).toBeCloseTo(screen.bottom - screen.top, 1);
      expect(px('--screen-top')).toBeGreaterThan(76);
      expect(px('--screen-top') + px('--screen-height')).toBeLessThan(height);
    }
  });

  it('uses the same wide query in the CSS, the timeline and the scene', () => {
    // Read from disk: vitest replaces imported CSS with an empty string.
    const css = readFileSync(join(import.meta.dirname, '../src/landing/landing.css'), 'utf8');
    expect(css).toContain(`@media ${STAGE_WIDE_QUERY} {`);
    expect(css).toContain(`@media ${STAGE_TOO_SHORT_QUERY} {`);
    stubMedia();
    const asked = vi.spyOn(window, 'matchMedia');
    const { one } = renderLanding();
    // No layout yet, so placeScreenSlot and the fake scene ask nothing: this is the GSAP timeline.
    expect(asked.mock.calls.map(([query]) => query)).toContain(STAGE_WIDE_QUERY);
    asked.mockClear();
    measureStage(one('.lp-canvas-host'), 1536, 730);
    expect(asked.mock.calls.map(([query]) => query)).toEqual([STAGE_WIDE_QUERY]);
  });
});

describe('short viewports', () => {
  it('leave none of the hand-off inline styles on the card when they replace the story', async () => {
    stubMedia();
    const { factory, one } = renderLanding();
    await waitFor(() => expect(factory).toHaveBeenCalled());
    const card = one('[data-story="stage-card"]');
    // Finish a real hand-off: its styles are written by tween callbacks, outside the GSAP context.
    const stage = ScrollTrigger.getAll().find((t) => t.trigger === one('[data-beat="stage"]'))!;
    act(() => void (stage.animation as gsap.core.Timeline).progress(0.95));
    const hand = gsap.globalTimeline
      .getChildren(false, true, false)
      .find((t) => (t as gsap.core.Tween).targets().some((x) => typeof (x as { t?: unknown }).t === 'number'))!;
    act(() => void hand.progress(1));
    expect(card.style.opacity).toBe('1');
    expect(card.style.transform).not.toBe('');
    env.short = true;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(one('main').dataset.motion).toBe('static');
    expect(card.style.opacity).toBe('');
    expect(card.style.transform).toBe('');
    expect(card.style.getPropertyValue('translate')).toBe('');
  });

  it('stack instead of pinning, and pin again once there is room', async () => {
    stubMedia({ short: true });
    const { factory, one } = renderLanding();
    expect(one('main').dataset.motion).toBe('static');
    expect(factory).not.toHaveBeenCalled();
    env.short = false;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(one('main').dataset.motion).toBe('story');
    await waitFor(() => expect(factory).toHaveBeenCalledTimes(1));
  });

  it('ignore height-only changes on touch screens (address bar, keyboard) but follow a rotation', () => {
    vi.stubGlobal('innerWidth', 390);
    stubMedia({ coarse: true });
    const { one } = renderLanding();
    env.short = true;
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(one('main').dataset.motion).toBe('story');
    vi.stubGlobal('innerWidth', 844);
    act(() => void window.dispatchEvent(new Event('resize')));
    expect(one('main').dataset.motion).toBe('static');
  });
});
