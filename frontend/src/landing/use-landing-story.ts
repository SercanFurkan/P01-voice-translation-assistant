import { useLayoutEffect, type RefObject } from 'react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { featureProgress } from './feature-progress';
import { INITIAL_SCENE_STATE, type LandingScene, type SceneFactory, type SceneState } from './types';

gsap.registerPlugin(ScrollTrigger);

export type LandingMode = 'static' | 'story';

interface Options {
  rootRef: RefObject<HTMLElement | null>;
  canvasRef: RefObject<HTMLElement | null>;
  mode: LandingMode;
  factory: SceneFactory;
  /** Called when the WebGL scene could not be created: the page falls back to the static version. */
  onFallback: () => void;
}

const FEATURE_COUNT = 4;

/**
 * Creates every scroll-driven piece of the landing page: the pinned laptop scene timeline,
 * the pinned feature section and the close. Pinning uses CSS sticky inside tall tracks; the
 * ScrollTriggers only scrub. In `static` mode nothing is created.
 */
export function useLandingStory({ rootRef, canvasRef, mode, factory, onFallback }: Options) {
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (mode !== 'story' || !root) return;

    let scene: LandingScene | null = null;
    let cancelled = false;
    const state: SceneState = { ...INITIAL_SCENE_STATE };
    const push = () => scene?.setState({ ...state });
    const q = (sel: string) => gsap.utils.toArray<HTMLElement>(sel, root);
    const one = (sel: string) => root.querySelector<HTMLElement>(sel);

    const ctx = gsap.context(() => {
      const stage = one('[data-beat="stage"]');
      const mm = gsap.matchMedia();
      mm.add({ wide: '(min-width: 768px)', narrow: '(max-width: 767px)' }, (c) => {
        const wide = Boolean((c.conditions as { wide?: boolean } | undefined)?.wide);
        if (!stage) return;
        const tl = gsap.timeline({
          defaults: { ease: 'none' },
          scrollTrigger: { trigger: stage, start: 'top top', end: 'bottom bottom', scrub: 0.6 },
          onUpdate: push,
        });
        const heroCopy = q('[data-story="hero-copy"]');
        const lead = q('[data-story="lead"]');
        const card = q('[data-story="stage-card"]');

        tl.to(heroCopy, { opacity: 0, y: -48, duration: 0.12 }, 0.02);
        tl.to(state, { rise: 1, duration: wide ? 0.34 : 0.3 }, 0.05);
        tl.to(state, { wordmark: 1, duration: 0.22 }, 0.08);
        tl.fromTo(lead, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.1 }, 0.16);
        tl.to(state, { open: 1, duration: wide ? 0.26 : 0.3 }, wide ? 0.36 : 0.32);
        if (wide) {
          tl.to(lead, { opacity: 0, duration: 0.08 }, 0.5);
          tl.to(state, { dolly: 1, duration: 0.3 }, 0.58);
          tl.to(state, { handoff: 1, duration: 0.09 }, 0.84);
          tl.fromTo(card, { opacity: 0, scale: 0.95 }, { opacity: 1, scale: 1, duration: 0.09 }, 0.88);
        } else {
          tl.fromTo(card, { opacity: 0, y: 40 }, { opacity: 1, y: 0, duration: 0.14 }, 0.8);
        }
        tl.to({}, { duration: 0.0001 }, 1);
      });

      // Pinned features: the active item follows scroll.
      const features = one('[data-beat="features"]');
      if (features) {
        const items = q('[data-feature]');
        const cards = q('[data-card]');
        const setActive = (index: number, local: number) => {
          items.forEach((el, i) => {
            const active = i === index;
            if (el.dataset.active !== String(active)) el.dataset.active = String(active);
            const fill = i < index ? 1 : active ? local : 0;
            el.style.setProperty('--fp', fill.toFixed(3));
          });
          cards.forEach((el, i) => {
            const active = i === index;
            if (el.dataset.active !== String(active)) el.dataset.active = String(active);
          });
        };
        setActive(0, 0);
        ScrollTrigger.create({
          trigger: features,
          start: 'top top',
          end: 'bottom bottom',
          onUpdate: (self) => {
            const { index, local } = featureProgress(self.progress, FEATURE_COUNT);
            setActive(index, local);
          },
        });
      }

      // Soft reveals for the sections between the features and the close.
      for (const id of ['works', 'export']) {
        const section = one(`[data-beat="${id}"]`);
        const items = section ? gsap.utils.toArray<HTMLElement>('[data-reveal]', section) : [];
        if (!section || items.length === 0) continue;
        gsap.from(items, {
          y: 32,
          opacity: 0,
          duration: 0.8,
          stagger: 0.1,
          ease: 'power3.out',
          scrollTrigger: { trigger: section, start: 'top 75%', once: true },
        });
      }

      gsap.from(q('[data-story="close-copy"] > *'), {
        y: 24,
        opacity: 0,
        duration: 0.7,
        stagger: 0.12,
        ease: 'power3.out',
        scrollTrigger: { trigger: one('[data-beat="close"]'), start: 'top 70%', once: true },
      });
    }, root);

    const host = canvasRef.current;
    if (host) {
      factory(host)
        .then((created) => {
          if (cancelled) {
            created?.dispose();
            return;
          }
          if (!created) {
            onFallback();
            return;
          }
          scene = created;
          push();
        })
        .catch(() => {
          if (!cancelled) onFallback();
        });
    } else {
      onFallback();
    }

    return () => {
      cancelled = true;
      scene?.dispose();
      scene = null;
      ctx.revert();
      ScrollTrigger.getAll()
        .filter((t) => t.trigger instanceof Node && root.contains(t.trigger))
        .forEach((t) => t.kill());
    };
  }, [rootRef, canvasRef, mode, factory, onFallback]);
}
