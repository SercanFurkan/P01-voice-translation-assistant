import { render, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import ExportAnywhere from '../src/landing/sections/ExportAnywhere';
import WorksWith from '../src/landing/sections/WorksWith';
import LandingPage from '../src/pages/LandingPage';

function stubMotion(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? reduce : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  ScrollTrigger.killAll();
});

describe('card motion: reduced motion', () => {
  it('creates no ScrollTriggers or tweens and leaves every card visible', () => {
    stubMotion(true);
    const baseline = gsap.globalTimeline.getChildren(true, true, true).length;
    const { container } = render(
      <>
        <WorksWith />
        <ExportAnywhere />
      </>,
    );
    expect(ScrollTrigger.getAll()).toHaveLength(0);
    expect(gsap.globalTimeline.getChildren(true, true, true)).toHaveLength(baseline);
    expect(container.querySelectorAll('.lp-slot')).toHaveLength(7);
    for (const el of container.querySelectorAll<HTMLElement>('.lp-slot, .lp-tab__wave i, .lp-md__c, .lp-np__table > *')) {
      expect(el.style.opacity).toBe('');
      expect(el.style.transform).toBe('');
    }
    expect(container.textContent).not.toContain('Tab audio captured');
    expect(container.querySelector('.lp-tab__dot')).toBeNull();
    expect(container.textContent).toContain('# Budget review');
    expect(container.textContent).toContain('minuvo-notes-2026-11-29.md');
  });
});

describe('card motion: motion allowed', () => {
  it('creates scroll triggers for both sections and kills them on unmount', () => {
    stubMotion(false);
    const baseline = gsap.globalTimeline.getChildren(true, true, true).length;
    const works = render(<WorksWith />);
    // The waveforms use an IntersectionObserver, not ScrollTrigger: one paused loop per bar.
    expect(ScrollTrigger.getAll()).toHaveLength(0);
    expect(gsap.globalTimeline.getChildren(true, true, true).length).toBe(baseline + 3 * 18);
    works.unmount();
    expect(gsap.globalTimeline.getChildren(true, true, true)).toHaveLength(baseline);
    expect(ScrollTrigger.getAll()).toHaveLength(0);

    const exp = render(<ExportAnywhere />);
    expect(gsap.globalTimeline.getChildren(true, true, true).length).toBeGreaterThan(baseline);
    exp.unmount();
    expect(ScrollTrigger.getAll()).toHaveLength(0);
    expect(gsap.globalTimeline.getChildren(true, true, true)).toHaveLength(baseline);
  });

  it('keeps loops paused until the card is on screen', () => {
    stubMotion(false);
    const { container, unmount } = render(<WorksWith />);
    const bar = container.querySelector<HTMLElement>('.lp-tab__wave i')!;
    const tweens = gsap.getTweensOf(bar);
    expect(tweens.length).toBe(1);
    expect(tweens[0]?.paused()).toBe(true);
    unmount();
  });

  it('loops the waveform while its card is visible and pauses it offscreen', () => {
    stubMotion(false);
    type Callback = (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
    let callback: Callback = () => {};
    const observed: Element[] = [];
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: Callback) {
          callback = cb;
        }
        observe(el: Element) {
          observed.push(el);
        }
        unobserve() {}
        disconnect() {}
      },
    );
    const { container, unmount } = render(<WorksWith />);
    const slots = Array.from(container.querySelectorAll('.lp-slot'));
    expect(observed).toEqual(slots);
    const loopsOf = (slot: Element) =>
      Array.from(slot.querySelectorAll('.lp-tab__wave i')).map((bar) => gsap.getTweensOf(bar)[0]!);
    expect(loopsOf(slots[0]!).every((t) => t.paused())).toBe(true);

    callback([{ target: slots[0]!, isIntersecting: true }]);
    expect(loopsOf(slots[0]!).every((t) => !t.paused())).toBe(true);
    expect(loopsOf(slots[1]!).every((t) => t.paused())).toBe(true);

    callback([{ target: slots[0]!, isIntersecting: false }]);
    expect(loopsOf(slots[0]!).every((t) => t.paused())).toBe(true);

    // A later layout change (or a parent re-run) cannot leave it stuck: visible again, running again.
    callback([{ target: slots[0]!, isIntersecting: true }]);
    expect(loopsOf(slots[0]!).every((t) => !t.paused())).toBe(true);
    unmount();
  });

  it('keeps the waveform looping after the landing page falls back to its static stage', async () => {
    // Regression: the story cleanup used to kill every ScrollTrigger inside the page.
    stubMotion(false);
    type Callback = (entries: Array<{ target: Element; isIntersecting: boolean }>) => void;
    const callbacks: Callback[] = [];
    const callback: Callback = (entries) => callbacks.forEach((cb) => cb(entries));
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        constructor(cb: Callback) {
          callbacks.push(cb);
        }
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    );
    const { container, unmount } = render(
      <MemoryRouter>
        <LandingPage sceneFactory={async () => null} />
      </MemoryRouter>,
    );
    await waitFor(() => expect(container.querySelector('main')?.dataset.motion).toBe('static'));
    const slot = container.querySelector('.lp-works .lp-slot')!;
    callback([{ target: slot, isIntersecting: true }]);
    const bar = slot.querySelector('.lp-tab__wave i')!;
    expect(gsap.getTweensOf(bar)[0]?.paused()).toBe(false);
    unmount();
  });

  it('typing text keeps the markdown content intact', () => {
    stubMotion(true);
    const { container } = render(<ExportAnywhere />);
    expect(container.querySelector('.lp-md')?.textContent).toBe(
      '# Budget review\n## Decisions\n- Draft review moves to Friday\n## Action items\n- [ ] Selin: approve the budget',
    );
  });
});
