import type { LandingScene } from '../types';

/** Default factory: three.js is only fetched when the landing page actually builds a scene. */
export async function loadScene(host: HTMLElement): Promise<LandingScene | null> {
  const mod = await import('./create-scene');
  return mod.createLandingScene(host);
}
