import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { handoffLayers } from '../src/landing/handoff';
import { registerSettler, settleBefore } from '../src/landing/jump';
import { DEMO_CYCLE, DEMO_TURNS, MIN_PAIR_SECONDS, ORIGINAL_WPS, TRANSLATION_WPS, turnTimes } from '../src/landing/scene/screen-demo';
import type { LandingScene, SceneFactory, SceneState } from '../src/landing/types';
import LandingPage from '../src/pages/LandingPage';

function stubMatchMedia(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion: reduce') ? reduce : query.includes('min-aspect-ratio'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

/** Fake page layout (happy-dom has none): document-space [top, bottom] per section. */
const LAYOUT: Array<[string, number, number]> = [
  ['[data-beat="stage"]', 0, 4000],
  ['#features', 4000, 7000],
  ['#works-with', 7000, 8000],
  ['#export', 8000, 9000],
  ['[data-beat="close"]', 9000, 9800],
];
let scrollTop = 0;

function stubLayout() {
  vi.stubGlobal('innerHeight', 900);
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const hit = LAYOUT.find(([sel]) => this.matches(sel)) ?? LAYOUT.find(([sel]) => this.closest(sel));
    const [, top, bottom] = hit ?? ['', 0, 0];
    return {
      top: top - scrollTop,
      bottom: bottom - scrollTop,
      left: 0,
      right: 1440,
      width: 1440,
      height: bottom - top,
      x: 0,
      y: top - scrollTop,
      toJSON: () => ({}),
    } as DOMRect;
  });
  return vi.spyOn(window, 'scrollTo').mockImplementation(((opts: ScrollToOptions) => {
    scrollTop = opts.top ?? 0;
  }) as typeof window.scrollTo);
}

function fakeScene() {
  const states: SceneState[] = [];
  const scene: LandingScene = { setState: (s) => states.push({ ...s }), dispose: () => {} };
  return { scene, states, last: () => states[states.length - 1]! };
}

/** Running hand-off tweens (they animate a plain `{ t }` object, not an element). */
function liveTweens() {
  return gsap.globalTimeline
    .getChildren(false, true, false)
    .filter((tw) => !tw.paused() && tw.progress() < 1)
    .filter((tw) => (tw as gsap.core.Tween).targets().some((x) => !(x instanceof Element) && typeof (x as { t?: unknown }).t === 'number'));
}

function renderLanding(factory: SceneFactory) {
  return render(
    <MemoryRouter>
      <LandingPage sceneFactory={factory} />
    </MemoryRouter>,
  );
}

function activeFeature(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>('[data-feature]')).findIndex((el) => el.dataset.active === 'true');
}

function triggerFor(sel: string) {
  const st = ScrollTrigger.getAll().find((t) => t.trigger instanceof Element && t.trigger.matches(sel));
  if (!st) throw new Error(`no trigger for ${sel}`);
  return st;
}

/** The laptop timeline (scrubbed by its ScrollTrigger). */
function stageTimeline() {
  return triggerFor('[data-beat="stage"]').animation as gsap.core.Timeline;
}

describe('screen to card hand-off layers', () => {
  it('never shows both layers half transparent, whichever way t moves', () => {
    for (let t = 0; t <= 1; t += 0.001) {
      const { screen: s, card } = handoffLayers(t);
      expect(s > 0.15 && s < 0.85 && card > 0.15 && card < 0.85).toBe(false);
      expect(s > 0.001 && card > 0.001).toBe(false);
    }
    expect(handoffLayers(0)).toEqual({ screen: 1, card: 0 });
    expect(handoffLayers(1)).toEqual({ screen: 0, card: 1 });
  });
});

describe('screen demo pace', () => {
  it('runs about twice as fast as before and keeps each caption pair readable', () => {
    expect(ORIGINAL_WPS).toBeGreaterThanOrEqual(6);
    expect(TRANSLATION_WPS).toBeGreaterThanOrEqual(7);
    // The previous loop took about 19 s.
    expect(DEMO_CYCLE).toBeLessThan(12);
    for (const turn of DEMO_TURNS) {
      const t = turnTimes(turn);
      expect(t.total - t.transStart).toBeGreaterThanOrEqual(MIN_PAIR_SECONDS);
    }
  });
});

describe('settle registry', () => {
  afterEach(() => vi.restoreAllMocks());

  it('finishes entrances on screen at the destination and leaves the rest', () => {
    scrollTop = 0;
    stubLayout();
    const make = (id: string) => {
      const el = document.createElement('section');
      el.id = id;
      document.body.appendChild(el);
      return el;
    };
    const works = make('works-with');
    const exp = make('export');
    const close = document.createElement('section');
    close.dataset.beat = 'close';
    document.body.appendChild(close);
    onTestFinished(() => [works, exp, close].forEach((el) => el.remove()));
    const done: string[] = [];
    const offs = [
      registerSettler(works, 'entrance', () => done.push('works')),
      registerSettler(exp, 'entrance', () => done.push('export')),
      registerSettler(close, 'entrance', () => done.push('close')),
      registerSettler(works, 'sync', () => done.push('sync')),
    ];
    settleBefore(works);
    // Export starts 1000px below the works top: not on screen after a 900px-tall jump.
    expect(done).toEqual(['works']);
    done.length = 0;
    settleBefore(exp);
    expect(done).toEqual(['works', 'export']);
    offs.forEach((off) => off());
    done.length = 0;
    settleBefore(close);
    expect(done).toEqual([]);
  });
});

describe('landing scroll effects', () => {
  beforeEach(() => {
    stubMatchMedia(false);
    scrollTop = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    ScrollTrigger.killAll();
    window.history.replaceState(null, '', '/');
  });

  it('the laptop scene follows scroll both ways and the hero returns at the top', async () => {
    const fake = fakeScene();
    renderLanding(async () => fake.scene);
    await waitFor(() => expect(fake.states.length).toBeGreaterThan(0));
    const tl = stageTimeline();
    const hero = document.querySelector<HTMLElement>('[data-story="hero-copy"]')!;

    act(() => void tl.progress(0.6));
    expect(fake.last().rise).toBe(1);
    expect(fake.last().open).toBeGreaterThan(0.5);
    expect(hero.style.opacity).toBe('0');

    act(() => void tl.progress(0.2));
    expect(fake.last().open).toBe(0);
    act(() => void tl.progress(0));
    expect(fake.last()).toMatchObject({ rise: 0, open: 0, dolly: 0 });
    expect(hero.style.opacity).toBe('1');
  });

  it('hands over screen to card and back without a double image', async () => {
    const fake = fakeScene();
    renderLanding(async () => fake.scene);
    await waitFor(() => expect(fake.states.length).toBeGreaterThan(0));
    const tl = stageTimeline();
    const card = document.querySelector<HTMLElement>('[data-story="stage-card"]')!;

    /** Steps the running hand-off tween and checks both layers at every step. */
    const walk = () => {
      const tweens = liveTweens();
      expect(tweens).toHaveLength(1);
      for (let i = 1; i <= 40; i++) {
        act(() => void tweens[0]!.progress(i / 40));
        const screenAlpha = 1 - fake.last().handoff;
        const cardAlpha = Number(card.style.opacity);
        expect(screenAlpha > 0.15 && screenAlpha < 0.85 && cardAlpha > 0.15 && cardAlpha < 0.85).toBe(false);
      }
    };

    act(() => void tl.progress(0.8));
    expect(liveTweens()).toHaveLength(0);
    act(() => void tl.progress(0.95));
    walk();
    expect(fake.last().handoff).toBe(1);
    expect(card.style.opacity).toBe('1');

    act(() => void tl.progress(0.7));
    walk();
    expect(fake.last().handoff).toBe(0);
    expect(card.style.opacity).toBe('0');
  });

  it('keeps the features indicator two-way', () => {
    const { container } = renderLanding(async () => fakeScene().scene);
    const st = triggerFor('[data-beat="features"]');
    act(() => st.vars.onUpdate!({ progress: 0.8 } as ScrollTrigger));
    expect(activeFeature(container)).toBe(3);
    act(() => st.vars.onUpdate!({ progress: 0.1 } as ScrollTrigger));
    expect(activeFeature(container)).toBe(0);
  });

  it('card reveals play once and never reverse', () => {
    const from = vi.spyOn(gsap, 'from');
    renderLanding(async () => fakeScene().scene);
    const reveals = from.mock.calls
      .map(([, vars]) => vars.scrollTrigger as ScrollTrigger.Vars | undefined)
      .filter((st): st is ScrollTrigger.Vars => Boolean(st));
    expect(reveals).toHaveLength(3);
    for (const st of reveals) {
      expect(st.once).toBe(true);
      expect(st.toggleActions).toBe('play none none none');
    }
  });
});

describe('nav jumps', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    ScrollTrigger.killAll();
    window.history.replaceState(null, '', '/');
  });

  it('jumps instantly behind a short fade, snaps the laptop scene and focuses the target heading', async () => {
    stubMatchMedia(false);
    scrollTop = 0;
    const scrollTo = stubLayout();
    const fake = fakeScene();
    const { container } = renderLanding(async () => fake.scene);
    await waitFor(() => expect(fake.states.length).toBeGreaterThan(0));
    const main = container.querySelector<HTMLElement>('main')!;
    const nav = within(screen.getByRole('navigation', { name: 'Sections' }));
    const update = vi.spyOn(ScrollTrigger, 'update');

    fireEvent.click(nav.getByRole('link', { name: 'Features' }));
    expect(main.dataset.jumping).toBe('out');
    expect(scrollTo).not.toHaveBeenCalled();
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    expect(scrollTo.mock.calls[0]![0]).toMatchObject({ top: 4000, behavior: 'instant' });
    // The scrubbed scene is synced to the new position at once: no scrub catch-up, no hand-off fade.
    expect(update).toHaveBeenCalled();
    const scrub = stageTimeline().scrollTrigger?.getTween();
    expect(!scrub || scrub.progress() === 1).toBe(true);
    expect(liveTweens()).toHaveLength(0);
    expect(document.activeElement?.id).toBe('features-title');
    expect(window.location.hash).toBe('#features');
    expect(nav.getByRole('link', { name: 'Features' }).getAttribute('aria-current')).toBe('page');
    await waitFor(() => expect(main.dataset.jumping).toBeUndefined());

    fireEvent.click(nav.getByRole('link', { name: 'Export' }));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(2));
    expect(document.activeElement?.id).toBe('export-title');
    expect(window.location.hash).toBe('#export');
    const revealed = container.querySelectorAll<HTMLElement>('[data-beat="works"] [data-reveal], [data-beat="export"] [data-reveal]');
    expect(revealed.length).toBeGreaterThan(0);
    for (const el of revealed) expect(el.style.opacity === '' || el.style.opacity === '1').toBe(true);
  });

  it('jumps to the hash section on first load', async () => {
    stubMatchMedia(false);
    scrollTop = 0;
    const scrollTo = stubLayout();
    window.history.replaceState(null, '', '/#export');
    const { container } = renderLanding(async () => fakeScene().scene);
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    expect(scrollTo.mock.calls[0]![0]).toMatchObject({ top: 8000, behavior: 'instant' });
    expect(document.activeElement?.id).toBe('export-title');
    const revealed = container.querySelectorAll<HTMLElement>('[data-beat="export"] [data-reveal]');
    for (const el of revealed) expect(el.style.opacity === '' || el.style.opacity === '1').toBe(true);
  });

  it('footer anchors jump the same way', async () => {
    stubMatchMedia(false);
    scrollTop = 0;
    const scrollTo = stubLayout();
    renderLanding(async () => fakeScene().scene);
    fireEvent.click(within(screen.getByRole('contentinfo')).getByRole('link', { name: 'Export' }));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    expect(window.location.hash).toBe('#export');
  });

  it('is an instant jump without fade under reduced motion', () => {
    stubMatchMedia(true);
    scrollTop = 0;
    const scrollTo = stubLayout();
    const { container } = renderLanding(async () => fakeScene().scene);
    const main = container.querySelector<HTMLElement>('main')!;
    fireEvent.click(within(screen.getByRole('navigation', { name: 'Sections' })).getByRole('link', { name: 'Works with' }));
    expect(scrollTo).toHaveBeenCalledTimes(1);
    expect(scrollTo.mock.calls[0]![0]).toMatchObject({ top: 7000, behavior: 'instant' });
    expect(main.dataset.jumping).toBeUndefined();
    expect(document.activeElement?.id).toBe('works-title');
    expect(window.location.hash).toBe('#works-with');
  });
});
