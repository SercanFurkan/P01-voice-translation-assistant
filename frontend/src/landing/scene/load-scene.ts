import type { LandingScene } from '../types';

/** Default factory: three.js is only fetched when the landing page actually builds a scene. */
export async function loadScene(canvas: HTMLCanvasElement): Promise<LandingScene | null> {
  const mod = await import('./create-scene');
  return mod.createLandingScene(canvas);
}
