/**
 * Instant section jumps for the landing page. A smooth scroll to a far anchor would drag the page
 * through every scroll-scrubbed scene at high speed; instead we finish the entrances before the
 * target, jump in one frame (behind a very short fade), snap the scrubbed scenes to the new scroll
 * position and move focus to the target heading.
 */

/**
 * `entrance`: a one-shot entrance (reveal, card story, card intro). It is finished before the jump
 * when it would be on screen (or above) at the destination, so the target section appears settled.
 * `sync`: a scroll-scrubbed scene. It runs after the jump, wherever the scene is, and snaps the scene
 * to the state of the new scroll position, so no catch-up animation plays when the fade ends.
 */
export type SettleKind = 'entrance' | 'sync';

interface Settler {
  el: Element;
  kind: SettleKind;
  settle: () => void;
}

const settlers = new Set<Settler>();

/** Registers a way to put an effect into its settled state. Returns the unregister function. */
export function registerSettler(el: Element, kind: SettleKind, settle: () => void): () => void {
  const entry: Settler = { el, kind, settle };
  settlers.add(entry);
  return () => {
    settlers.delete(entry);
  };
}

/** Finishes every entrance that lies before (or on screen at) `target`. Layout is read once, on click. */
export function settleBefore(target: Element): number {
  const targetTop = target.getBoundingClientRect().top;
  const viewport = window.innerHeight || document.documentElement.clientHeight || 0;
  let count = 0;
  for (const s of [...settlers]) {
    if (s.kind !== 'entrance') continue;
    if (s.el.getBoundingClientRect().top < targetTop + viewport) {
      s.settle();
      count++;
    }
  }
  return count;
}

/** Snaps every scrubbed scene to the current scroll position (called right after the jump). */
export function syncScenes(): void {
  for (const s of [...settlers]) if (s.kind === 'sync') s.settle();
}

/** Fade-out and fade-in of the main content around the jump (sum stays below 200 ms). */
export const JUMP_FADE_OUT_MS = 80;
export const JUMP_FADE_IN_MS = 110;

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function scrollMarginTop(el: Element): number {
  const value = parseFloat(getComputedStyle(el).scrollMarginTop || '0');
  return Number.isFinite(value) ? value : 0;
}

function focusHeading(target: HTMLElement) {
  const heading = target.querySelector<HTMLElement>('h1, h2') ?? target;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  heading.focus({ preventScroll: true });
}

function land(target: HTMLElement, href: string) {
  settleBefore(target);
  const top = target.getBoundingClientRect().top + window.scrollY - scrollMarginTop(target);
  window.scrollTo({ top: Math.max(0, top), left: 0, behavior: 'instant' as ScrollBehavior });
  syncScenes();
  if (window.location.hash !== href) window.history.replaceState(null, '', href);
  focusHeading(target);
}

const wait = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Jumps to `#id`. Returns false when there is no such element (the caller keeps the default
 * behaviour). With motion allowed and a `fadeRoot`, the root's content fades out for
 * JUMP_FADE_OUT_MS, the page jumps while invisible and fades back in. Under reduced motion it is an
 * instant jump.
 */
export function jumpToSection(href: string, fadeRoot?: HTMLElement | null): Promise<void> | false {
  if (!href.startsWith('#') || href.length < 2) return false;
  const target = document.getElementById(href.slice(1));
  if (!target) return false;
  if (!fadeRoot || prefersReducedMotion()) {
    land(target, href);
    return Promise.resolve();
  }
  fadeRoot.dataset.jumping = 'out';
  return wait(JUMP_FADE_OUT_MS).then(() => {
    land(target, href);
    fadeRoot.dataset.jumping = 'in';
    return wait(JUMP_FADE_IN_MS).then(() => {
      if (fadeRoot.dataset.jumping === 'in') delete fadeRoot.dataset.jumping;
    });
  });
}
