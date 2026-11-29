import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { registerSettler, settleBefore } from '../src/landing/jump';
import { createOneWay, handoffLayers } from '../src/landing/one-way';
import { DEMO_CYCLE, DEMO_TURNS, MIN_PAIR_SECONDS, ORIGINAL_WPS, TRANSLATION_WPS, turnTimes } from '../src/landing/scene/screen-demo';
import type { LandingScene, SceneFactory, SceneState } from '../src/landing/types';
import LandingPage from '../src/pages/LandingPage';

function stubMatchMedia(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion: reduce') ? reduce : query.includes('min-width'),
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
    return { top: top - scrollTop, bottom: bottom - scrollTop, left: 0, right: 1440, width: 1440, height: bottom - top, x: 0, y: top - scrollTop, toJSON: () => ({}) } as DOMRect;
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

/** Captures the ScrollTrigger configs so tests can feed scroll progress by hand. */
function captureTriggers() {
  const configs: ScrollTrigger.StaticVars[] = [];
  const original = ScrollTrigger.create.bind(ScrollTrigger);
  vi.spyOn(ScrollTrigger, 'create').mockImplementation((vars) => {
    configs.push(vars);
    return original(vars);
  });
  const find = (sel: string) => {
    const vars = configs.find((c) => c.trigger instanceof Element && c.trigger.matches(sel));
    if (!vars?.onUpdate) throw new Error(`no trigger for ${sel}`);
    return (progress: number) => act(() => vars.onUpdate!({ progress } as ScrollTrigger));
  };
  return { find };
}

/** Finishes every running tween (catch-up, hand-off), as if enough time had passed. */
function advance(_seconds: number) {
  act(() => {
    for (let i = 0; i < 6; i++) {
      const live = gsap.globalTimeline
        .getChildren(true, true, false)
        .filter((t) => !t.paused() && t.progress() < 1 && t.vars.repeat !== -1 && !t.scrollTrigger);
      if (live.length === 0) break;
      live.forEach((t) => t.progress(1));
    }
  });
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

describe('one-way progress', () => {
  it('never decreases after reaching a point', () => {
    const way = createOneWay();
    const seen: number[] = [];
    for (const p of [0.1, 0.4, 0.2, 0.0, 0.6, 0.55, 1.4, 0.3]) {
      way.push(p);
      seen.push(way.value);
    }
    expect(seen).toEqual([0.1, 0.4, 0.4, 0.4, 0.6, 0.6, 1, 1]);
    expect(way.push(0.5)).toBe(false);
  });
});

describe('screen to card hand-off', () => {
  it('never shows both layers half transparent at the same time', () => {
    for (let t = 0; t <= 1; t += 0.001) {
      const { screen: s, card } = handoffLayers(t);
      const bothMid = s > 0.15 && s < 0.85 && card > 0.15 && card < 0.85;
      expect(bothMid).toBe(false);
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
    // The previous loop took ~19 s.
    expect(DEMO_CYCLE).toBeLessThan(12);
    for (const turn of DEMO_TURNS) {
      const t = turnTimes(turn);
      expect(t.total - t.transStart).toBeGreaterThanOrEqual(MIN_PAIR_SECONDS);
    }
  });
});

describe('settleBefore', () => {
  afterEach(() => vi.restoreAllMocks());

  it('finishes scenes fully above the target and entrances visible at the destination', () => {
    scrollTop = 0;
    stubLayout();
    const make = (id: string) => {
      const el = document.createElement('section');
      el.id = id;
      document.body.appendChild(el);
      return el;
    };
    const features = make('features');
    const works = make('works-with');
    const exp = make('export');
    onTestFinished(() => [features, works, exp, stage].forEach((el) => el.remove()));
    const stage = document.createElement('div');
    stage.dataset.beat = 'stage';
    document.body.appendChild(stage);
    const done: string[] = [];
    const offs = [
      registerSettler(stage, 'scene', () => done.push('stage')),
      registerSettler(features, 'scene', () => done.push('features')),
      registerSettler(works, 'entrance', () => done.push('works')),
      registerSettler(exp, 'entrance', () => done.push('export')),
    ];
    settleBefore(features);
    expect(done).toEqual(['stage']);
    done.length = 0;
    settleBefore(works);
    // Export starts 1000px below the works top: not on screen after a 900px-tall jump.
    expect(done).toEqual(['stage', 'features', 'works']);
    done.length = 0;
    settleBefore(exp);
    expect(done).toEqual(['stage', 'features', 'works', 'export']);
    offs.forEach((off) => off());
    done.length = 0;
    settleBefore(exp);
    expect(done).toEqual([]);
  });
});

describe('landing scroll effects are one-way', () => {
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

  it('scrolling back up does not rewind the laptop scene', async () => {
    const triggers = captureTriggers();
    const fake = fakeScene();
    renderLanding(async () => fake.scene);
    await waitFor(() => expect(fake.states.length).toBeGreaterThan(0));
    const stage = triggers.find('[data-beat="stage"]');

    stage(0.5);
    advance(2);
    const mid = fake.last();
    expect(mid.rise).toBeGreaterThan(0.9);
    expect(mid.open).toBeGreaterThan(0.4);

    const before = fake.states.length;
    stage(0.1);
    stage(0);
    advance(2);
    for (const s of fake.states.slice(before)) {
      expect(s.rise).toBeGreaterThanOrEqual(mid.rise);
      expect(s.open).toBeGreaterThanOrEqual(mid.open);
    }
    expect(fake.last()).toEqual(mid);

    // Down again past the hand-off, then back up: the card and the open laptop stay.
    stage(1);
    advance(3);
    const end = fake.last();
    expect(end).toMatchObject({ rise: 1, open: 1, dolly: 1, handoff: 1 });
    const card = document.querySelector<HTMLElement>('[data-story="stage-card"]')!;
    expect(card.style.opacity).toBe('1');
    stage(0.2);
    advance(3);
    expect(fake.last()).toEqual(end);
    expect(card.style.opacity).toBe('1');
  });

  it('keeps the furthest feature active when scrolling back', () => {
    const triggers = captureTriggers();
    const { container } = renderLanding(async () => fakeScene().scene);
    const features = triggers.find('[data-beat="features"]');
    features(0.8);
    expect(activeFeature(container)).toBe(3);
    features(0.1);
    expect(activeFeature(container)).toBe(3);
  });

  it('reveals play once and never reverse', () => {
    const from = vi.spyOn(gsap, 'from');
    renderLanding(async () => fakeScene().scene);
    const reveals = from.mock.calls
      .map(([, vars]) => vars.scrollTrigger as ScrollTrigger.Vars | undefined)
      .filter((st): st is ScrollTrigger.Vars => Boolean(st));
    expect(reveals).toHaveLength(3);
    for (const st of reveals) {
      expect(st.once).toBe(true);
      expect(st.toggleActions ?? 'play none none none').toBe('play none none none');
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

  it('settles the scenes before the target, jumps instantly and focuses the target heading', async () => {
    stubMatchMedia(false);
    scrollTop = 0;
    const scrollTo = stubLayout();
    const fake = fakeScene();
    const { container } = renderLanding(async () => fake.scene);
    await waitFor(() => expect(fake.states.length).toBeGreaterThan(0));
    const main = container.querySelector<HTMLElement>('main')!;
    const nav = within(screen.getByRole('navigation', { name: 'Sections' }));

    fireEvent.click(nav.getByRole('link', { name: 'Features' }));
    expect(main.dataset.jumping).toBe('out');
    expect(scrollTo).not.toHaveBeenCalled();
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(1));
    expect(scrollTo.mock.calls[0]![0]).toMatchObject({ behavior: 'instant' });
    // Everything before the target is finished at the moment of the jump.
    expect(fake.last()).toMatchObject({ rise: 1, open: 1, dolly: 1, handoff: 1 });
    expect(container.querySelector<HTMLElement>('[data-story="stage-card"]')!.style.opacity).toBe('1');
    // The target itself starts at its own beginning.
    expect(activeFeature(container)).toBe(0);
    expect(document.activeElement?.id).toBe('features-title');
    expect(window.location.hash).toBe('#features');
    expect(nav.getByRole('link', { name: 'Features' }).getAttribute('aria-current')).toBe('page');
    await waitFor(() => expect(main.dataset.jumping).toBeUndefined());

    fireEvent.click(nav.getByRole('link', { name: 'Export' }));
    await waitFor(() => expect(scrollTo).toHaveBeenCalledTimes(2));
    expect(activeFeature(container)).toBe(3);
    expect(document.activeElement?.id).toBe('export-title');
    expect(window.location.hash).toBe('#export');
    const revealed = container.querySelectorAll<HTMLElement>('[data-beat="works"] [data-reveal], [data-beat="export"] [data-reveal]');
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
