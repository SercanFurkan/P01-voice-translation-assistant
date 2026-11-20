import type { CreateSpeechServices, SpeechServices } from '@p01/shared';
import type { Env } from './config';

/**
 * Default service wiring: `createSpeechServices` from the speech package.
 * Imported lazily so the backend (and its tests with injected services) can run
 * before the speech package exists.
 */
export async function loadSpeechServices(env: Env): Promise<SpeechServices> {
  const specifier = '@p01/speech';
  const mod = (await import(/* @vite-ignore */ specifier)) as { createSpeechServices: CreateSpeechServices };
  return mod.createSpeechServices(env);
}
