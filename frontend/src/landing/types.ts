/** Scroll-driven values (all 0..1) pushed from the GSAP timeline into the WebGL scene. */
export interface SceneState {
  /** Laptop rises from the bottom edge to the centre. */
  rise: number;
  /** Lid opens. */
  open: number;
  /** Camera moves toward the screen (ignored on compact viewports). */
  dolly: number;
  /** Giant wordmark behind the laptop fades in. */
  wordmark: number;
  /** Screen texture hands over to the DOM caption card (1 = screen transparent). */
  handoff: number;
}

export const INITIAL_SCENE_STATE: SceneState = { rise: 0, open: 0, dolly: 0, wordmark: 0, handoff: 0 };

export interface LandingScene {
  setState(state: SceneState): void;
  /** Releases every GPU resource, observer and listener. Safe to call twice. */
  dispose(): void;
}

/**
 * Resolves to null when WebGL is unavailable. Injected in tests.
 * The scene creates its own canvas inside `host` and removes it on dispose, so a lost
 * WebGL context never leaks into a later mount (React StrictMode, remounts).
 */
export type SceneFactory = (host: HTMLElement) => Promise<LandingScene | null>;
