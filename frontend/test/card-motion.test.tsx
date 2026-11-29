import { render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import ExportAnywhere from '../src/landing/sections/ExportAnywhere';
import WorksWith from '../src/landing/sections/WorksWith';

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
    expect(container.textContent).toContain('Tab audio captured');
    expect(container.textContent).toContain('# Budget review');
    expect(container.textContent).toContain('minuvo-notes-2026-11-29.md');
  });
});

describe('card motion: motion allowed', () => {
  it('creates scroll triggers for both sections and kills them on unmount', () => {
    stubMotion(false);
    const baseline = gsap.globalTimeline.getChildren(true, true, true).length;
    const works = render(<WorksWith />);
    // one live-audio trigger per card (the once-only entrance trigger may already have fired)
    expect(ScrollTrigger.getAll().length).toBeGreaterThanOrEqual(3);
    works.unmount();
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

  it('typing text keeps the markdown content intact', () => {
    stubMotion(true);
    const { container } = render(<ExportAnywhere />);
    expect(container.querySelector('.lp-md')?.textContent).toBe(
      '# Budget review\n## Decisions\n- Draft review moves to Friday\n## Action items\n- [ ] Selin: approve the budget',
    );
  });
});
