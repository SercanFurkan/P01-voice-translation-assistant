import {
  AUDIO_FORMAT,
  AUDIO_FRAME_DURATION_MS,
  DEFAULT_BIDIRECTIONAL,
  DEFAULT_SOURCE_LANGUAGE,
  DEFAULT_TARGET_LANGUAGE,
  LANGUAGES,
  PROTOCOL_VERSION,
  type ConfigResponse,
} from '@p01/shared';
import { sendJson } from '../respond';
import type { Router } from '../router';

export function registerConfigRoute(router: Router): void {
  router.get('/api/config', ({ res, app }) => {
    const body: ConfigResponse = {
      protocolVersion: PROTOCOL_VERSION,
      languages: LANGUAGES,
      defaults: {
        sourceLanguage: DEFAULT_SOURCE_LANGUAGE,
        targetLanguage: DEFAULT_TARGET_LANGUAGE,
        bidirectional: DEFAULT_BIDIRECTIONAL,
      },
      audio: { ...AUDIO_FORMAT, frameDurationMs: AUDIO_FRAME_DURATION_MS },
      features: { translatePartials: app.config.translatePartials },
      limits: { maxSessionMinutes: app.config.maxSessionMinutes, resumeGraceMs: app.config.resumeGraceMs },
      services: app.services.modes,
    };
    sendJson(res, 200, body);
  });
}
