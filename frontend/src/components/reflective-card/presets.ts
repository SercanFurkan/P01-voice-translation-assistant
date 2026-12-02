import type { ReflectiveCardProps } from './ReflectiveCard';

/** Warm silver plate for the cream landing page. Dark ink (#211912) stays readable on it. */
export const WARM_SILVER: Pick<
  ReflectiveCardProps,
  'theme' | 'tint' | 'metalness' | 'roughness' | 'glare' | 'tiltStrength' | 'bevel' | 'intro' | 'width' | 'height' | 'radius'
> = {
  theme: 'light',
  tint: '#fff3e6',
  metalness: 0.7,
  roughness: 0.35,
  glare: 0.45,
  tiltStrength: 8,
  bevel: 3,
  intro: true,
  width: '100%',
  height: '100%',
  radius: 20,
};
