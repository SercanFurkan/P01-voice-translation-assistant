import { useLayoutEffect, type RefObject } from 'react';
import { gsap } from 'gsap';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { featureProgress } from './feature-progress';
import { handoffLayers, HANDOFF_SECONDS } from './handoff';
import { registerSettler } from './jump';
import { finalScreenRect, frameStage } from './scene/framing';
import { measureStage, STAGE_WIDE_QUERY } from './stage-layout';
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

/** Puts the hand-off card's slot exactly on the rectangle where the 3D screen ends up. */
export function placeScreenSlot(host: HTMLElement): void {
  const slot = host.closest('.lp-stage')?.querySelector<HTMLElement>('.lp-screen-slot');
  const { clientWidth: width, clientHeight: height } = host;
  if (!slot || width === 0 || height === 0) return;
  const { left, top, right, bottom } = finalScreenRect(frameStage(measureStage(host, width, height)));
  slot.style.setProperty('--screen-left', `${left.toFixed(2)}px`);
  slot.style.setProperty('--screen-top', `${top.toFixed(2)}px`);
  slot.style.setProperty('--screen-width', `${(right - left).toFixed(2)}px`);
  slot.style.setProperty('--screen-height', `${(bottom - top).toFixed(2)}px`);
}

const FEATURE_COUNT = 4;
/** Stage progress at which the screen hands over to the DOM card (and back). */
export const HANDOFF_AT = { wide: 0.86, narrow: 0.8 } as const;

/**
 * Creates every scroll-driven piece of the landing page: the pinned laptop scene timeline,
 * the pinned feature section and the reveals. Pinning uses CSS sticky inside tall tracks.
 *
 * The laptop scene and the feature indicator follow scroll in both directions. The entrances
 * below them (reveals, card stories, card intros) play once and never reverse. Each piece
 * registers a settler so a nav jump can show the destination already settled.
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

    const ctx = gsap.context(() => {
      const stage = one('[data-beat="stage"]');
      const mm = gsap.matchMedia();
      // One query (shared with the CSS and the 3D scene) and its complement: a pair such as
      // min-width 768 / max-width 767 matches neither at fractional widths (browser zoom).
      mm.add({ wide: STAGE_WIDE_QUERY, always: 'all' }, (c) => {
        const wide = Boolean((c.conditions as { wide?: boolean } | undefined)?.wide);
        if (!stage) return;
        // Re-runs when the layout flips mid-story (rotation): start from a clean state, or the new
        // timeline would record half-finished values as its starting point.
        Object.assign(state, INITIAL_SCENE_STATE);
        const heroCopy = q('[data-story="hero-copy"]');
        const lead = q('[data-story="lead"]');
        const card = q('[data-story="stage-card"]');
        const handoffAt = wide ? HANDOFF_AT.wide : HANDOFF_AT.narrow;

        // Screen <-> card hand-off: a short time-based swap whenever the threshold is crossed, in
        // either direction, sequenced so the screen and the card are never both half transparent.
        const hand = { t: 0 };
        let handWant = 0;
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
        const aimHand = (want: number) => {
          if (want === handWant) return;
          handWant = want;
          handTween?.kill();
          handTween = gsap.to(hand, {
            t: want,
            duration: HANDOFF_SECONDS * Math.abs(want - hand.t),
            ease: 'none',
            onUpdate: applyHand,
          });
        };

        const tl = gsap.timeline({
          defaults: { ease: 'none' },
          scrollTrigger: { trigger: stage, start: 'top top', end: 'bottom bottom', scrub: 0.6 },
          onUpdate: () => {
            push();
            aimHand(tl.progress() >= handoffAt ? 1 : 0);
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

        // After a nav jump: show the state of the new scroll position at once (no scrub catch-up,
        // no hand-off fade), while the content is still faded out.
        const off = registerSettler(stage, 'sync', () => {
          ScrollTrigger.update();
          tl.scrollTrigger?.getTween()?.progress(1);
          aimHand(tl.progress() >= handoffAt ? 1 : 0);
          handTween?.progress(1);
        });
        return () => {
          off();
          handTween?.kill();
          // Written from tween callbacks, which the context does not record and so cannot revert.
          gsap.set(card, { clearProps: 'opacity,transform,translate,rotate,scale' });
        };
      });

      // Pinned features: the active item is an indicator and follows scroll both ways.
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

      // Entrances below the laptop: play once, never reverse; a jump past them finishes them.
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
    const place = () => {
      if (host && !cancelled) placeScreenSlot(host);
    };
    place();
    const slotObserver = typeof ResizeObserver === 'undefined' || !host ? null : new ResizeObserver(place);
    if (host) slotObserver?.observe(host);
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
          // Reveal the canvas only now (CSS fades it in), never while it is still warming up.
          host.dataset.ready = 'true';
        })
        .catch(() => {
          if (!cancelled) onFallback();
        });
    } else {
      onFallback();
    }

    return () => {
      cancelled = true;
      slotObserver?.disconnect();
      unregister.forEach((fn) => fn());
      scene?.dispose();
      scene = null;
      if (host) delete host.dataset.ready;
      // Only our own context: killing every trigger inside the root would also kill the triggers of
      // child sections (e.g. the works-with waveforms) whose effects do not re-run with this one.
      ctx.revert();
    };
  }, [rootRef, canvasRef, mode, factory, onFallback]);
}
