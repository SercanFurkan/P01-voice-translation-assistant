/**
 * One-way progress: scroll effects on the landing page only ever play forward. Once a scene has
 * reached a point, scrolling back up keeps it there. A fresh page load starts at 0 again.
 */
export interface OneWay {
  readonly value: number;
  /** Feeds raw scroll progress (0..1). Returns true only when the stored maximum grew. */
  push(progress: number): boolean;
}

export function createOneWay(): OneWay {
  let max = 0;
  return {
    get value() {
      return max;
    },
    push(progress) {
      const p = Math.min(1, Math.max(0, progress));
      if (p <= max) return false;
      max = p;
      return true;
    },
  };
}

const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Seconds the whole screen-to-card hand-off takes once its scroll threshold is passed. */
export const HANDOFF_SECONDS = 0.45;
/** The 3D screen is gone by this point of the hand-off. */
const SCREEN_OUT = 0.4;
/** The DOM card starts appearing at this point, after the screen is fully gone. */
const CARD_IN = 0.5;

/**
 * Opacity of the 3D screen texture and of the DOM card at hand-off time `t` (0..1).
 * The two never overlap: the screen fades to the cream backing first, then the card fades in,
 * so the user never sees both layers half transparent (no double image).
 */
export function handoffLayers(t: number): { screen: number; card: number } {
  const p = clamp01(t);
  return {
    screen: 1 - smooth(clamp01(p / SCREEN_OUT)),
    card: smooth(clamp01((p - CARD_IN) / (1 - CARD_IN))),
  };
}
