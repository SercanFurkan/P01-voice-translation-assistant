import { StrictMode } from 'react';
import { render, screen, waitFor, within } from '@testing-library/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { featureProgress } from '../src/landing/feature-progress';
import { createRenderGate } from '../src/landing/scene/render-gate';
import { DEMO_CYCLE, DEMO_LINES, demoFrame } from '../src/landing/scene/screen-demo';
import type { LandingScene, SceneFactory } from '../src/landing/types';
import LandingPage from '../src/pages/LandingPage';

function stubMatchMedia(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => {
    let matches = false;
    if (query.includes('prefers-reduced-motion: reduce')) matches = reduce;
    else if (query.includes('min-width')) matches = true;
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
      screen.getByRole('heading', { level: 1, name: 'Speak Turkish. Read English. Leave with the decisions.' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Half the room missed what was decided.' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'From speech to decisions.' })).toBeTruthy();
    for (const item of ['Live transcript', 'Instant translation', 'Decisions and action items', 'Notes you can download']) {
      expect(screen.getByRole('heading', { level: 3, name: item })).toBeTruthy();
    }
    expect(screen.getByRole('heading', { name: 'Your next meeting, written down.' })).toBeTruthy();
    await waitFor(() => expect(factory).toHaveBeenCalled());
  });

  it('links sign up and log in to their routes', async () => {
    renderLanding(async () => fakeScene());
    const hero = screen.getByTestId('beat-hero');
    expect(within(hero).getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe('/signup');
    expect(within(hero).getByRole('link', { name: 'Log in' }).getAttribute('href')).toBe('/login');
    const close = screen.getByTestId('beat-close');
    expect(within(close).getByRole('link', { name: 'Create your account' }).getAttribute('href')).toBe('/signup');
  });

  it('keeps the demo captions and feature cards in the DOM for screen readers', () => {
    renderLanding(async () => fakeScene());
    expect(screen.getAllByText('Taslağı cuma günü gözden geçirelim.').length).toBeGreaterThan(0);
    expect(screen.getAllByText("Let's review the draft on Friday.").length).toBeGreaterThan(0);
    expect(screen.getByText('meeting-notes.md')).toBeTruthy();
    expect(screen.getByText('Approve the budget')).toBeTruthy();
    const canvas = screen.getByTestId('lp-canvas');
    expect(canvas.getAttribute('aria-hidden')).toBe('true');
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
      (el) => el.style.opacity === '0' || el.style.visibility === 'hidden',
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
  it('types the Turkish line first, then the English line, then the next pair', () => {
    expect(demoFrame(0).rows[0]).toEqual({ tr: '', en: '' });
    const early = demoFrame(0.5).rows[0]!;
    expect(early.tr.length).toBeGreaterThan(0);
    expect(early.en).toBe('');
    const first = DEMO_LINES[0]!;
    const done = demoFrame(2.5).rows[0]!;
    expect(done.tr).toBe(first.tr);
    expect(done.en.length).toBeGreaterThan(0);
    const later = demoFrame(5.6);
    expect(later.rows).toHaveLength(2);
    expect(later.rows[0]).toEqual(first);
  });

  it('loops', () => {
    expect(demoFrame(DEMO_CYCLE + 0.5)).toEqual(demoFrame(0.5));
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
