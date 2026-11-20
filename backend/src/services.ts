import type { SpeechServices } from '@p01/shared';
import { createSpeechServices } from '@p01/speech';
import type { Env } from './config';

/** Default service wiring: `createSpeechServices(env)` from the speech package (real or mock per service). */
export function loadSpeechServices(env: Env): SpeechServices {
  return createSpeechServices(env);
}
