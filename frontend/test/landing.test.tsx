import { StrictMode } from 'react';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { featureProgress } from '../src/landing/feature-progress';
import { createRenderGate } from '../src/landing/scene/render-gate';
import { DEMO_CYCLE, DEMO_TURNS, PARTICIPANTS, demoKey, demoState } from '../src/landing/scene/screen-demo';
import type { LandingScene, SceneFactory } from '../src/landing/types';
import { LANDING_LANGUAGES } from '../src/landing/sections/Features';
import LandingPage from '../src/pages/LandingPage';

function stubMatchMedia(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => {
    let matches = false;
    if (query.includes('prefers-reduced-motion: reduce')) matches = reduce;
    else if (query.includes('min-aspect-ratio')) matches = true;
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    };
  });
}

function fakeScene() {
  const setState = vi.fn<LandingScene['setState']>();
  const dispose = vi.fn<LandingScene['dispose']>();
  const scene: LandingScene = { setState, dispose };
  return Object.assign(scene, { setState, dispose });
}

function renderLanding(factory: SceneFactory) {
  return render(
    <MemoryRouter>
      <LandingPage sceneFactory={factory} />
    </MemoryRouter>,
  );
}

describe('LandingPage', () => {
  beforeEach(() => stubMatchMedia(false));
  afterEach(() => {
    vi.unstubAllGlobals();
    ScrollTrigger.killAll();
  });

  it('renders every heading and the feature items', async () => {
    const factory = vi.fn<SceneFactory>(async () => fakeScene());
    renderLanding(factory);
    expect(
      screen.getByRole('heading', { level: 1, name: 'Every language in the room. One set of notes.' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Half the room missed what was decided.' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'From speech to decisions.' })).toBeTruthy();
    for (const item of [
      'Any language to any language',
      'Live transcript and translation',
      'Notes that catch what matters',
      'Export as PDF or Markdown',
    ]) {
      expect(screen.getByRole('heading', { level: 3, name: item })).toBeTruthy();
    }
    expect(screen.getByRole('heading', { name: 'Your next meeting, written down.' })).toBeTruthy();
    await waitFor(() => expect(factory).toHaveBeenCalled());
  });

  it('names 10 languages in the subline and shows all of them as chips', () => {
    renderLanding(async () => fakeScene());
    expect(screen.getByText(/listens in 10 languages/)).toBeTruthy();
    const chips = within(screen.getByRole('list', { name: 'Supported languages' })).getAllByRole('listitem');
    expect(chips.map((c) => c.textContent)).toEqual([...LANDING_LANGUAGES]);
    expect(chips).toHaveLength(10);
  });

  it('shows a non-English example pair, the notes parts with keywords and the PDF export', () => {
    renderLanding(async () => fakeScene());
    expect(screen.getByText("Il nous faut plus de temps jusqu'à vendredi.").getAttribute('lang')).toBe('fr');
    expect(screen.getByText('German to French')).toBeTruthy();
    const keywords = within(screen.getByRole('list', { name: 'Keywords' })).getAllByRole('listitem');
    expect(keywords.map((k) => k.textContent)).toEqual(['budget', 'draft', 'Friday']);
    expect(screen.getByText('Downloads')).toBeTruthy();
    expect(screen.getByText('Meeting notes')).toBeTruthy();
    expect(within(screen.getByRole('group', { name: 'Export as PDF or Markdown example' })).getByText('PDF')).toBeTruthy();
  });

  it('keeps sign up and log in out of the hero and in the nav', () => {
    renderLanding(async () => fakeScene());
    const hero = screen.getByTestId('beat-hero');
    expect(within(hero).queryByRole('link', { name: 'Sign up' })).toBeNull();
    expect(within(hero).queryByRole('link', { name: 'Log in' })).toBeNull();
    const header = screen.getByRole('banner');
    expect(within(header).getAllByRole('link', { name: 'Sign up' })).toHaveLength(1);
    const signUp = within(screen.getByRole('navigation', { name: 'Sections' })).getByRole('link', { name: 'Sign up' });
    expect(signUp.getAttribute('href')).toBe('/signup');
    expect(signUp.getAttribute('data-variant')).toBe('primary');
    expect(signUp.getAttribute('aria-current')).toBeNull();
    expect(within(header).getByRole('link', { name: 'Log in' }).getAttribute('href')).toBe('/login');
    const close = screen.getByTestId('beat-close');
    expect(within(close).getByRole('link', { name: 'Create your account' }).getAttribute('href')).toBe('/signup');
    expect(within(close).getByRole('link', { name: 'Log in' }).getAttribute('href')).toBe('/login');
    expect(within(close).getByText('Free demo accounts')).toBeTruthy();
    expect(within(close).getByText('Budget review')).toBeTruthy();
  });

  it('nav anchors point at existing section ids', () => {
    const { container } = renderLanding(async () => fakeScene());
    const nav = within(screen.getByRole('navigation', { name: 'Sections' }));
    for (const [name, id] of [['Features', 'features'], ['Works with', 'works-with'], ['Export', 'export']] as const) {
      expect(nav.getByRole('link', { name }).getAttribute('href')).toBe('#' + id);
      expect(container.querySelector('#' + id)).not.toBeNull();
    }
  });

  it('scroll-spy marks the section in view as the current nav item', () => {
    type Callback = (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
    let callback: Callback = () => {};
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: Callback) {
          callback = cb;
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const { container } = renderLanding(async () => fakeScene());
    const nav = within(screen.getByRole('navigation', { name: 'Sections' }));
    expect(nav.queryByRole('link', { current: 'page' })).toBeNull();
    act(() => callback([{ target: container.querySelector('#works-with')!, isIntersecting: true }]));
    expect(nav.getByRole('link', { name: 'Works with' }).getAttribute('aria-current')).toBe('page');
    expect(nav.getByRole('link', { name: 'Features' }).getAttribute('aria-current')).toBeNull();
    act(() => callback([{ target: container.querySelector('#works-with')!, isIntersecting: false }]));
    expect(nav.queryByRole('link', { current: 'page' })).toBeNull();
  });

  it('footer links resolve', () => {
    const { container } = renderLanding(async () => fakeScene());
    const footer = within(screen.getByRole('contentinfo'));
    expect(footer.getByRole('link', { name: 'Zoom web' }).getAttribute('href')).toBe('#works-with');
    expect(footer.getByRole('link', { name: 'Export' }).getAttribute('href')).toBe('#export');
    expect(footer.getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe('/signup');
    expect(footer.getByText('© 2026 Minuvo')).toBeTruthy();
    for (const a of container.querySelectorAll('footer a[href^="#"]')) {
      expect(container.querySelector(a.getAttribute('href')!)).not.toBeNull();
    }
  });

  it('keeps the demo captions and feature cards in the DOM for screen readers', () => {
    renderLanding(async () => fakeScene());
    expect(screen.getAllByText('Wir brauchen bis Freitag mehr Zeit.').length).toBeGreaterThan(0);
    expect(screen.getAllByText('We need more time until Friday.').length).toBeGreaterThan(0);
    expect(screen.getByText('meeting-notes.md')).toBeTruthy();
    expect(screen.getAllByText('Approve the budget').length).toBeGreaterThan(0);
    const canvas = screen.getByTestId('lp-canvas');
    expect(canvas.getAttribute('aria-hidden')).toBe('true');
  });

  it('hands over to a meeting card: four participants, captions with translations and notes', () => {
    renderLanding(async () => fakeScene());
    const card = screen.getByRole('group', { name: /Meeting with live captions/ });
    for (const name of ['Selin', 'Lukas', 'Amira', 'You']) expect(within(card).getAllByText(name).length).toBeGreaterThan(0);
    expect(within(card).getByText('I will approve the budget.')).toBeTruthy();
    const arabic = within(card).getByText('سأرسل الملاحظات اليوم.');
    expect(arabic.getAttribute('dir')).toBe('rtl');
    expect(within(card).getByText('Draft review moves to Friday')).toBeTruthy();
    expect(within(card).getByText('budget')).toBeTruthy();
  });

  it('uses no em dashes in copy', () => {
    const { container } = renderLanding(async () => fakeScene());
    expect(container.textContent).not.toContain('—');
  });

  it('creates ScrollTriggers and hands progress to the scene, then disposes on unmount', async () => {
    const scene = fakeScene();
    const { unmount, container } = renderLanding(async () => scene);
    expect(ScrollTrigger.getAll().length).toBeGreaterThan(0);
    await waitFor(() => expect(scene.setState).toHaveBeenCalled());
    expect(container.querySelector('[data-motion]')?.getAttribute('data-motion')).toBe('story');
    unmount();
    expect(scene.dispose).toHaveBeenCalledTimes(1);
    expect(ScrollTrigger.getAll()).toHaveLength(0);
  });

  it('disposes a scene that resolves after unmount', async () => {
    const scene = fakeScene();
    let resolve!: (s: LandingScene) => void;
    const pending = new Promise<LandingScene | null>((r) => (resolve = r));
    const { unmount } = renderLanding(() => pending);
    unmount();
    resolve(scene);
    await waitFor(() => expect(scene.dispose).toHaveBeenCalledTimes(1));
  });

  it('shows the hero text on the first render and keeps the canvas hidden until the scene is ready', async () => {
    let resolve!: (s: LandingScene) => void;
    const pending = new Promise<LandingScene | null>((r) => (resolve = r));
    const { container } = renderLanding(() => pending);
    const h1 = screen.getByRole('heading', { level: 1 });
    expect(h1.closest<HTMLElement>('[data-story="hero-copy"]')?.style.opacity).toBe('');
    expect(h1.style.opacity).toBe('');
    expect(container.querySelector('.lp-laptop-art')).toBeNull();
    const host = screen.getByTestId('lp-canvas');
    expect(host.dataset.ready).toBeUndefined();
    resolve(fakeScene());
    await waitFor(() => expect(host.dataset.ready).toBe('true'));
  });

  it('creates no scene and no ScrollTrigger under reduced motion, with all content visible', () => {
    stubMatchMedia(true);
    const factory = vi.fn<SceneFactory>(async () => fakeScene());
    const { container } = renderLanding(factory);
    expect(factory).not.toHaveBeenCalled();
    expect(ScrollTrigger.getAll()).toHaveLength(0);
    expect(container.querySelector('[data-motion]')?.getAttribute('data-motion')).toBe('static');
    expect(screen.queryByTestId('lp-canvas')).toBeNull();
    expect(container.querySelector('.lp-laptop-art')).not.toBeNull();
    const hidden = Array.from(container.querySelectorAll<HTMLElement>('*')).filter(
      (el) => !el.closest('.pill-nav') && (el.style.opacity === '0' || el.style.visibility === 'hidden'),
    );
    expect(hidden).toHaveLength(0);
  });

  it('falls back to the static page when WebGL is unavailable', async () => {
    const { container } = renderLanding(async () => null);
    await waitFor(() =>
      expect(container.querySelector('[data-motion]')?.getAttribute('data-motion')).toBe('static'),
    );
    expect(screen.queryByTestId('lp-canvas')).toBeNull();
    expect(container.querySelector('.lp-laptop-art')).not.toBeNull();
    expect(ScrollTrigger.getAll()).toHaveLength(0);
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });

  it('falls back when the scene factory throws', async () => {
    const { container } = renderLanding(async () => {
      throw new Error('boom');
    });
    await waitFor(() =>
      expect(container.querySelector('[data-motion]')?.getAttribute('data-motion')).toBe('static'),
    );
  });
});

describe('LandingPage remounts (React StrictMode)', () => {
  beforeEach(() => stubMatchMedia(false));
  afterEach(() => {
    vi.unstubAllGlobals();
    ScrollTrigger.killAll();
  });

  /**
   * Mimics WebGL: disposing a scene force-loses the context of the canvas it drew on, and a
   * lost canvas can never host a working scene again (the browser keeps the same context).
   */
  function webglLikeFactory() {
    const lost = new WeakSet<HTMLElement>();
    const live: { scene: ReturnType<typeof fakeScene>; canvas: HTMLElement }[] = [];
    const factory = vi.fn<SceneFactory>(async (host) => {
      const canvas = host instanceof HTMLCanvasElement ? host : document.createElement('canvas');
      if (lost.has(canvas)) return null;
      if (canvas !== host) host.appendChild(canvas);
      await Promise.resolve(); // like waiting for fonts
      const scene = fakeScene();
      scene.dispose.mockImplementation(() => {
        lost.add(canvas);
        if (canvas !== host) canvas.remove();
      });
      live.push({ scene, canvas });
      return scene;
    });
    const working = () => live.filter((l) => l.scene.dispose.mock.calls.length === 0 && !lost.has(l.canvas) && l.canvas.isConnected);
    return { factory, working };
  }

  it('gives a remount after an unmount a working scene and no fallback', async () => {
    const { factory, working } = webglLikeFactory();
    const ui = (
      <MemoryRouter>
        <LandingPage sceneFactory={factory} />
      </MemoryRouter>
    );
    render(ui).unmount();
    const { container } = render(ui);
    await waitFor(() => expect(working()).toHaveLength(1));
    expect(container.querySelector('[data-motion]')?.getAttribute('data-motion')).toBe('story');
    expect(container.querySelectorAll('canvas')).toHaveLength(1);
  });

  it('survives StrictMode double effects with a working scene and no fallback', async () => {
    const { factory, working } = webglLikeFactory();
    const { container } = render(
      <StrictMode>
        <MemoryRouter>
          <LandingPage sceneFactory={factory} />
        </MemoryRouter>
      </StrictMode>,
    );
    await waitFor(() => expect(working()).toHaveLength(1));
    await waitFor(() => expect(working()[0]!.scene.setState).toHaveBeenCalled());
    expect(factory.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(container.querySelector('[data-motion]')?.getAttribute('data-motion')).toBe('story');
    expect(container.querySelectorAll('canvas')).toHaveLength(1);
  });
});

describe('featureProgress', () => {
  it('maps scroll progress to the active item and local progress', () => {
    expect(featureProgress(0, 4)).toEqual({ index: 0, local: 0 });
    expect(featureProgress(0.3, 4).index).toBe(1);
    expect(featureProgress(0.3, 4).local).toBeCloseTo(0.2);
    expect(featureProgress(1, 4)).toEqual({ index: 3, local: 1 });
    expect(featureProgress(5, 4).index).toBe(3);
    expect(featureProgress(-1, 4).index).toBe(0);
  });
});

describe('screen demo', () => {
  it('cycles through four speakers: original first, then its translation', () => {
    expect(DEMO_TURNS.map((t) => PARTICIPANTS[t.speaker]!.name)).toEqual(['Lukas', 'You', 'Selin', 'Amira']);
    expect(demoState(0)).toMatchObject({ turn: 0, originalWords: 0, translationWords: 0, notes: 0 });
    const early = demoState(0.8);
    expect(early.originalWords).toBeGreaterThan(0);
    expect(early.translationWords).toBe(0);
    const first = DEMO_TURNS[0]!;
    const mid = demoState(2.3);
    expect(mid.originalWords).toBe(first.original.split(' ').length);
    expect(mid.translationWords).toBeGreaterThan(0);
  });

  it('uses the required example lines, with Arabic as a right-to-left speaker', () => {
    expect(DEMO_TURNS[0]).toMatchObject({ original: 'Wir brauchen bis Freitag mehr Zeit.', translation: 'We need more time until Friday.' });
    expect(DEMO_TURNS.find((t) => t.original === 'Bütçeyi ben onaylayacağım.')?.translation).toBe('I will approve the budget.');
    expect(PARTICIPANTS.find((p) => p.name === 'Amira')).toMatchObject({ lang: 'AR', rtl: true });
  });

  it('reveals the notes one by one and clears them when the loop restarts', () => {
    const counts: number[] = [];
    for (let t = 0; t < DEMO_CYCLE; t += 0.05) counts.push(demoState(t).notes);
    expect(Math.max(...counts)).toBe(4);
    for (let i = 1; i < counts.length; i++) expect(counts[i]! - counts[i - 1]!).toBeLessThanOrEqual(1);
    expect(counts.every((c, i) => i === 0 || c >= counts[i - 1]!)).toBe(true);
    expect(demoState(DEMO_CYCLE + 0.01).notes).toBe(0);
  });

  it('loops, and gives equal keys only for equal states', () => {
    expect(demoState(DEMO_CYCLE + 0.5)).toEqual(demoState(0.5));
    expect(demoKey(demoState(0.5))).toBe(demoKey(demoState(DEMO_CYCLE + 0.5)));
    expect(demoKey(demoState(0.5))).not.toBe(demoKey(demoState(1.5)));
  });

  it('changes state far less often than a frame loop would (cheap redraws)', () => {
    let changes = 0;
    let last = '';
    for (let t = 0; t < DEMO_CYCLE; t += 1 / 60) {
      const key = demoKey(demoState(t));
      if (key !== last) changes++;
      last = key;
    }
    expect(changes).toBeLessThan(DEMO_CYCLE * 8);
  });
});

describe('render gate', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('is active only while on screen and the tab is visible', () => {
    let callback: IntersectionObserverCallback = () => {};
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: IntersectionObserverCallback) {
          callback = cb;
        }
        observe() {}
        disconnect() {}
      },
    );
    const changes: boolean[] = [];
    const gate = createRenderGate(document.createElement('canvas'), (a) => changes.push(a));
    expect(gate.active).toBe(false);
    callback([{ isIntersecting: true } as IntersectionObserverEntry], {} as IntersectionObserver);
    expect(gate.active).toBe(true);

    Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gate.active).toBe(false);
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => false });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(gate.active).toBe(true);

    callback([{ isIntersecting: false } as IntersectionObserverEntry], {} as IntersectionObserver);
    expect(changes).toEqual([true, false, true, false]);
    gate.dispose();
  });
});
