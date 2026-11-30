import type { StageBox } from './scene/framing';

/**
 * Single source for "wide" (dolly into the screen) vs portrait (card under the laptop). The same query
 * is used by landing.css, the GSAP timeline and the 3D scene. They must not decide from their own
 * widths: media queries include the scrollbar, the canvas does not, and they used to disagree.
 */
export const STAGE_WIDE_QUERY = '(min-aspect-ratio: 1/1)';

/** Too short to pin anything (phone landscape, heavy browser zoom): the page stacks and scrolls normally. */
export const STAGE_TOO_SHORT_QUERY = '(max-height: 479.98px)';

const GAP = 10;
const EDGE = 12;

export function mediaMatches(query: string): boolean {
  return typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(query).matches;
}

/**
 * Reads the free space around the laptop from the real layout. Uses offset boxes, which ignore the
 * transforms GSAP animates, so it is safe to call in the middle of the story.
 */
export function measureStage(host: HTMLElement, width: number, height: number): StageBox {
  const compact = !mediaMatches(STAGE_WIDE_QUERY);
  const root = host.closest<HTMLElement>('.lp');
  const stage = host.closest<HTMLElement>('.lp-stage');
  const top = root?.querySelector<HTMLElement>('.lp-nav__inner')?.offsetHeight ?? 0;
  const lead = stage?.querySelector<HTMLElement>('[data-story="lead"]');
  const card = stage?.querySelector<HTMLElement>('[data-story="stage-card"]');
  const leadBottom = lead ? lead.offsetTop + lead.offsetHeight : 0;
  return {
    width,
    height,
    compact,
    top,
    clearTop: Math.max(top, leadBottom) + GAP,
    clearBottom: compact && card && card.offsetHeight > 0 ? card.offsetTop - GAP : height - EDGE,
  };
}
