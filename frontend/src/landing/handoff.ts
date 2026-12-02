const clamp01 = (t: number) => Math.min(1, Math.max(0, t));
const smooth = (t: number) => t * t * (3 - 2 * t);

/** Seconds a full screen-to-card (or card-to-screen) hand-off takes once its threshold is crossed. */
export const HANDOFF_SECONDS = 0.45;
/** The 3D screen is gone by this point of the hand-off. */
const SCREEN_OUT = 0.4;
/** The DOM card starts appearing at this point, after the screen is fully gone. */
const CARD_IN = 0.5;

/**
 * Opacity of the 3D screen texture and of the DOM card at hand-off time `t` (0 = screen, 1 = card).
 * The two never overlap in either direction: going forward the screen fades to the cream backing
 * before the card appears; going back the card is gone before the screen returns. No double image.
 */
export function handoffLayers(t: number): { screen: number; card: number } {
  const p = clamp01(t);
  return {
    screen: 1 - smooth(clamp01(p / SCREEN_OUT)),
    card: smooth(clamp01((p - CARD_IN) / (1 - CARD_IN))),
  };
}
