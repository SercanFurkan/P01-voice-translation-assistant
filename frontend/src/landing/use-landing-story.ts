import { useLayoutEffect, type RefObject } from 'react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { featureProgress } from './feature-progress';
import { registerSettler } from './jump';
import { createOneWay, handoffLayers, HANDOFF_SECONDS } from './one-way';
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
/** Seconds the stage timeline needs to catch up with a new scroll maximum (replaces scrub smoothing). */
export const STAGE_CATCH_UP = 0.6;
/** Stage progress at which the screen hands over to the DOM card. */
export const HANDOFF_AT = { wide: 0.86, narrow: 0.8 } as const;

/**
 * Creates every scroll-driven piece of the landing page: the pinned laptop scene timeline,
 * the pinned feature section and the reveals. Pinning uses CSS sticky inside tall tracks.
 *
 * Every effect is one-way: the scroll triggers only feed a running maximum, so scrolling back up
 * never rewinds a scene, and each effect registers a settler so a nav jump can finish it at once.
 * In `static` mode nothing is created.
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
    const unregister: Array<() => void> = [];

    // Kept outside matchMedia so a breakpoint switch resumes from the furthest point reached.
    const stageWay = createOneWay();
    const hand = { t: 0 };

    const ctx = gsap.context(() => {
      const stage = one('[data-beat="stage"]');
      const mm = gsap.matchMedia();
      mm.add({ wide: '(min-width: 768px)', narrow: '(max-width: 767px)' }, (c) => {
        const wide = Boolean((c.conditions as { wide?: boolean } | undefined)?.wide);
        if (!stage) return;
        const heroCopy = q('[data-story="hero-copy"]');
        const lead = q('[data-story="lead"]');
        const card = q('[data-story="stage-card"]');
        const handoffAt = wide ? HANDOFF_AT.wide : HANDOFF_AT.narrow;

        // Screen-to-card hand-off: a short time-based swap once the threshold is passed,
        // sequenced so the screen and the card are never both half transparent.
        let handTween: gsap.core.Tween | null = null;
        const applyHand = () => {
          const layers = handoffLayers(hand.t);
          if (wide) {
            state.handoff = 1 - layers.screen;
            gsap.set(card, { opacity: layers.card, scale: 0.97 + 0.03 * layers.card });
          } else {
            gsap.set(card, { opacity: layers.card, y: 40 * (1 - layers.card) });
          }
          push();
        };
        const startHandoff = () => {
          if (handTween || hand.t >= 1) return;
          handTween = gsap.to(hand, { t: 1, duration: HANDOFF_SECONDS, ease: 'none', onUpdate: applyHand });
        };

        const tl = gsap.timeline({
          paused: true,
          defaults: { ease: 'none' },
          onUpdate: () => {
            push();
            if (tl.progress() >= handoffAt) startHandoff();
          },
        });
        tl.to(heroCopy, { opacity: 0, y: -48, duration: 0.12 }, 0.02);
        tl.to(state, { rise: 1, duration: wide ? 0.34 : 0.3 }, 0.05);
        tl.to(state, { wordmark: 1, duration: 0.22 }, 0.08);
        tl.fromTo(lead, { opacity: 0, y: 24 }, { opacity: 1, y: 0, duration: 0.1 }, 0.16);
        tl.to(state, { open: 1, duration: wide ? 0.26 : 0.3 }, wide ? 0.36 : 0.32);
        if (wide) {
          tl.to(lead, { opacity: 0, duration: 0.08 }, 0.5);
          tl.to(state, { dolly: 1, duration: 0.3 }, 0.58);
        }
        tl.to({}, { duration: 0.0001 }, 1);
        applyHand();
        if (stageWay.value > 0) tl.progress(stageWay.value);

        // The trigger only raises the maximum; the timeline eases toward it and never back.
        let catchUp: gsap.core.Tween | null = null;
        ScrollTrigger.create({
          trigger: stage,
          start: 'top top',
          end: 'bottom bottom',
          onUpdate: (self) => {
            if (!stageWay.push(self.progress)) return;
            catchUp?.kill();
            catchUp = gsap.to(tl, { progress: stageWay.value, duration: STAGE_CATCH_UP, ease: 'power2.out' });
          },
        });

        const off = registerSettler(stage, 'scene', () => {
          stageWay.push(1);
          catchUp?.kill();
          handTween?.kill();
          tl.progress(1);
          hand.t = 1;
          applyHand();
        });
        return () => {
          off();
          catchUp?.kill();
          handTween?.kill();
        };
      });

      // Pinned features: the active item follows the furthest point reached.
      const features = one('[data-beat="features"]');
      if (features) {
        const items = q('[data-feature]');
        const cards = q('[data-card]');
        const featWay = createOneWay();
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
        const render = () => {
          const { index, local } = featureProgress(featWay.value, FEATURE_COUNT);
          setActive(index, local);
        };
        render();
        ScrollTrigger.create({
          trigger: features,
          start: 'top top',
          end: 'bottom bottom',
          onUpdate: (self) => {
            if (featWay.push(self.progress)) render();
          },
        });
        unregister.push(
          registerSettler(features, 'scene', () => {
            featWay.push(1);
            render();
          }),
        );
      }

      // Soft reveals: play once, never reverse; a jump past them finishes them.
      const reveal = (trigger: HTMLElement | null, targets: HTMLElement[], vars: gsap.TweenVars, start: string) => {
        if (!trigger || targets.length === 0) return;
        const tween = gsap.from(targets, {
          ...vars,
          scrollTrigger: { trigger, start, once: true, toggleActions: 'play none none none' },
        });
        unregister.push(registerSettler(trigger, 'entrance', () => tween.progress(1)));
      };
      for (const id of ['works', 'export']) {
        const section = one(`[data-beat="${id}"]`);
        const items = section ? gsap.utils.toArray<HTMLElement>('[data-reveal]', section) : [];
        reveal(section, items, { y: 32, opacity: 0, duration: 0.8, stagger: 0.1, ease: 'power3.out' }, 'top 75%');
      }
      reveal(
        one('[data-beat="close"]'),
        q('[data-story="close-copy"] > *'),
        { y: 24, opacity: 0, duration: 0.7, stagger: 0.12, ease: 'power3.out' },
        'top 70%',
      );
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
      unregister.forEach((fn) => fn());
      scene?.dispose();
      scene = null;
      ctx.revert();
      ScrollTrigger.getAll()
        .filter((t) => t.trigger instanceof Node && root.contains(t.trigger))
        .forEach((t) => t.kill());
    };
  }, [rootRef, canvasRef, mode, factory, onFallback]);
}
