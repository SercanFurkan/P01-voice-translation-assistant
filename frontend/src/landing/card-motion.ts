import { useLayoutEffect, type RefObject } from 'react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

const EASE = 'power3.out';

/** True only when the user has not asked for reduced motion. Without matchMedia (tests) we stay static. */
export function motionAllowed(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false;
  return !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function hoverCapable(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(hover: hover) and (pointer: fine)').matches;
}

/** Staggered rise-and-fade of the card slots, once, when the list scrolls into view. */
function enter(list: HTMLElement, slots: HTMLElement[], onEnter?: () => void) {
  gsap.from(slots, {
    y: 28,
    opacity: 0,
    duration: 0.6,
    stagger: 0.12,
    ease: EASE,
    scrollTrigger: { trigger: list, start: 'top 85%', once: true, onEnter },
  });
}

/**
 * Works-with cards: entrance, plus waveform bars that move like live audio. The bars and the
 * live dot only run while their card is on screen. Everything is skipped under reduced motion.
 */
export function useWorksMotion(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !motionAllowed()) return;
    const ctx = gsap.context(() => {
      const list = root.querySelector<HTMLElement>('.lp-works__tabs');
      const slots = gsap.utils.toArray<HTMLElement>('.lp-slot', root);
      if (!list || slots.length === 0) return;
      enter(list, slots);

      for (const slot of slots) {
        const bars = gsap.utils.toArray<HTMLElement>('.lp-tab__wave i', slot);
        const loops = bars.map((bar, i) => {
          const r = ((i * 53) % 17) / 17;
          return gsap
            .fromTo(
              bar,
              { scaleY: 0.35 + r * 0.3 },
              { scaleY: 1, duration: 0.38 + r * 0.45, ease: 'sine.inOut', repeat: -1, yoyo: true, paused: true },
            )
            .progress(r);
        });
        ScrollTrigger.create({
          trigger: slot,
          start: 'top bottom',
          end: 'bottom top',
          onToggle: (self) => {
            loops.forEach((t) => t.paused(!self.isActive));
            slot.dataset.live = String(self.isActive);
          },
        });
      }
    }, root);
    return () => ctx.revert();
  }, [ref]);
}

type Story = (card: HTMLElement) => gsap.core.Timeline | null;

const T = (card: HTMLElement, sel: string) => gsap.utils.toArray<HTMLElement>(sel, card);

/** Each preview tells its own short story. Built paused; the start state is applied right away. */
const STORIES: Record<string, Story> = {
  pdf: (card) => {
    const tl = gsap.timeline({ paused: true, defaults: { ease: EASE } });
    tl.from(T(card, '.lp-pdf__logo'), { opacity: 0, duration: 0.2 });
    tl.from(T(card, '.lp-pdf__bar, .lp-pdf__h, .lp-pdf__table i'), {
      scaleX: 0,
      transformOrigin: 'left center',
      duration: 0.28,
      stagger: 0.07,
    }, 0.05);
    return tl;
  },
  md: (card) => {
    const tl = gsap.timeline({ paused: true });
    tl.from(T(card, '.lp-md__c'), { opacity: 0, duration: 0.01, stagger: { amount: 1.5 }, ease: 'none' });
    return tl;
  },
  notion: (card) => {
    const tl = gsap.timeline({ paused: true, defaults: { ease: EASE } });
    tl.fromTo(T(card, '.lp-np__tick'), { scale: 0.3, opacity: 0 }, { scale: 1, opacity: 1, duration: 0.28 }, 0.2);
    tl.from(T(card, '.lp-np__table > *'), { x: 18, opacity: 0, duration: 0.28, stagger: { each: 0.05 } }, 0.5);
    return tl;
  },
  notebooklm: (card) => {
    const tl = gsap.timeline({ paused: true, defaults: { ease: EASE } });
    tl.from(T(card, '.lp-nb__src--new'), { y: -22, opacity: 0, duration: 0.3 }, 0.1);
    tl.from(T(card, '.lp-nb__sel'), { opacity: 0, scale: 0.96, duration: 0.24 }, 0.55);
    tl.from(T(card, '.lp-nb__mark'), { scale: 0, duration: 0.2 }, 0.62);
    return tl;
  },
};

/** Export cards: entrance, then each preview plays its story when it enters view and replays on hover. */
export function useExportMotion(ref: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const root = ref.current;
    if (!root || !motionAllowed()) return;
    const cleanups: Array<() => void> = [];
    const ctx = gsap.context(() => {
      const list = root.querySelector<HTMLElement>('.lp-targets');
      const slots = gsap.utils.toArray<HTMLElement>('.lp-slot', root);
      if (!list || slots.length === 0) return;
      const stories = new Map<HTMLElement, gsap.core.Timeline>();
      for (const slot of slots) {
        const card = slot.querySelector<HTMLElement>('[data-target]');
        const make = card ? STORIES[card.dataset.target ?? ''] : undefined;
        const tl = card && make ? make(card) : null;
        if (tl) stories.set(slot, tl);
      }
      enter(list, slots, () => {
        slots.forEach((slot, i) => stories.get(slot)?.delay(0.25 + i * 0.12).restart());
      });
      if (hoverCapable()) {
        for (const [slot, tl] of stories) {
          const replay = () => {
            if (!tl.isActive()) tl.delay(0).restart();
          };
          slot.addEventListener('pointerenter', replay);
          cleanups.push(() => slot.removeEventListener('pointerenter', replay));
        }
      }
    }, root);
    return () => {
      cleanups.forEach((fn) => fn());
      ctx.revert();
    };
  }, [ref]);
}
