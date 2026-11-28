import { useLayoutEffect, type RefObject } from 'react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';

gsap.registerPlugin(ScrollTrigger);

const REDUCE = '(prefers-reduced-motion: reduce)';
const OK = '(prefers-reduced-motion: no-preference)';

/** Pinned, scrubbed timeline for one beat. */
function pinned(root: HTMLElement, beat: string, length: string) {
  return gsap.timeline({
    defaults: { ease: 'none' },
    scrollTrigger: {
      trigger: root.querySelector(`[data-beat="${beat}"]`),
      start: 'top top',
      end: length,
      pin: true,
      scrub: 0.6,
      anticipatePin: 1,
    },
  });
}

/**
 * Builds the landing scroll story. With reduced motion nothing is created and
 * every element keeps its static, fully visible state from CSS.
 */
export function useScrollStory(rootRef: RefObject<HTMLElement | null>) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    const q = (sel: string) => gsap.utils.toArray<HTMLElement>(sel, root);

    const ctx = gsap.context(() => {
      const mm = gsap.matchMedia();
      mm.add({ reduce: REDUCE, ok: OK }, (c) => {
        const reduce = Boolean((c.conditions as { reduce?: boolean } | undefined)?.reduce);
        root.dataset.motion = reduce ? 'static' : 'story';
        if (reduce) return;

        // Beat 1: hero lines type in by themselves.
        gsap
          .timeline({ delay: 0.4 })
          .from(q('[data-story="hero-copy"] > *'), { y: 18, opacity: 0, duration: 0.7, stagger: 0.12, ease: 'power3.out' }, 0)
          .from(q('[data-story="hero-card"]'), { y: 24, opacity: 0, duration: 0.8, ease: 'power3.out' }, 0.2)
          .fromTo(
            q('[data-story="hero-line"]'),
            { clipPath: 'inset(0 100% 0 0)' },
            { clipPath: 'inset(0 0% 0 0)', duration: 1.1, stagger: 1.0, ease: 'steps(24)' },
            0.9,
          );

        // Beat 2: page darkens, bubbles drift against each other.
        gsap.to(q('[data-story="problem-dim"]'), {
          opacity: 1,
          ease: 'none',
          scrollTrigger: { trigger: q('[data-beat="problem"]')[0], start: 'top 80%', end: 'top 20%', scrub: true },
        });
        q('[data-story="bubble"]').forEach((el, i) => {
          gsap.to(el, {
            y: i % 2 ? -50 : 50,
            x: i % 2 ? 24 : -24,
            ease: 'none',
            scrollTrigger: { trigger: q('[data-beat="problem"]')[0], start: 'top bottom', end: 'bottom top', scrub: true },
          });
        });

        // Beat 3 (pinned): bubbles line up inside the glass card.
        const sol = pinned(root, 'solution', '+=110%');
        q('[data-story="sol-original"]').forEach((el, i) => {
          sol.fromTo(
            el,
            { x: i % 2 ? 70 : -70, y: i % 2 ? -40 : 30, rotate: i % 2 ? 4 : -5, opacity: 0.55 },
            { x: 0, y: 0, rotate: 0, opacity: 1, duration: 1 },
            i * 0.5,
          );
        });
        sol.fromTo(q('[data-story="sol-translation"]'), { opacity: 0, y: 12 }, { opacity: 1, y: 0, duration: 0.8, stagger: 0.5 }, 0.9);
        sol.fromTo(q('[data-story="sol-label"]'), { opacity: 0, scale: 0.9 }, { opacity: 1, scale: 1, duration: 0.5 }, '>');

        // Beat 4: steps rise into the strip.
        gsap.from(q('[data-story="step"]'), {
          y: 36,
          opacity: 0,
          duration: 0.7,
          stagger: 0.15,
          ease: 'power3.out',
          scrollTrigger: { trigger: q('[data-beat="how"]')[0], start: 'top 70%', once: true },
        });

        // Beat 5 (pinned): transcript fades, note cards appear.
        const notes = pinned(root, 'notes', '+=110%');
        notes.to(q('[data-story="notes-line"]'), { opacity: 0.12, duration: 1, stagger: 0.2 }, 0);
        notes.fromTo(q('[data-story="note-card"]'), { opacity: 0, y: 30 }, { opacity: 1, y: 0, duration: 0.8, stagger: 0.45 }, 0.5);
        notes.fromTo(q('[data-story="note-download"]'), { opacity: 0 }, { opacity: 1, duration: 0.5 }, '>');

        // Beat 6: close rises in.
        gsap.from(q('[data-story="close-copy"] > *'), {
          y: 24,
          opacity: 0,
          duration: 0.7,
          stagger: 0.12,
          ease: 'power3.out',
          scrollTrigger: { trigger: q('[data-beat="close"]')[0], start: 'top 70%', once: true },
        });
      });
    }, root);

    return () => {
      ctx.revert();
      ScrollTrigger.getAll().forEach((t) => t.kill());
    };
  }, [rootRef]);
}
