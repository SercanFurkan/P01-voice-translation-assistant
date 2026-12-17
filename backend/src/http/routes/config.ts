import {
  AUDIO_FORMAT,
  AUDIO_FRAME_DURATION_MS,
  DEFAULT_BIDIRECTIONAL,
  DEFAULT_NOTES_LANGUAGE,
  DEFAULT_SOURCE_LANGUAGE,
  DEFAULT_TARGET_LANGUAGE,
  LANGUAGES,
  LATEST_PROTOCOL_VERSION,
  SUPPORTED_PROTOCOL_VERSIONS,
  type ConfigResponse,
} from '@p01/shared';
import { sendJson } from '../respond';
import type { Router } from '../router';

export function registerConfigRoute(router: Router): void {
  router.get('/api/config', ({ res, app }) => {
    const body: ConfigResponse = {
      protocolVersion: LATEST_PROTOCOL_VERSION,
      supportedProtocolVersions: [...SUPPORTED_PROTOCOL_VERSIONS],
      languages: LANGUAGES,
      defaults: {
        sourceLanguage: DEFAULT_SOURCE_LANGUAGE,
        targetLanguage: DEFAULT_TARGET_LANGUAGE,
        bidirectional: DEFAULT_BIDIRECTIONAL,
        notesLanguage: DEFAULT_NOTES_LANGUAGE,
      },
      audio: { ...AUDIO_FORMAT, frameDurationMs: AUDIO_FRAME_DURATION_MS },
      features: {
        translatePartials: app.config.translatePartials,
        liveNotes: app.config.liveNotes,
        diarization: app.config.diarization,
        platformSpeakers: true,
      },
      limits: {
        maxSessionMinutes: app.config.maxSessionMinutes,
        resumeGraceMs: app.config.resumeGraceMs,
        liveNotesIntervalMs: app.config.liveNotesIntervalMs,
      },
      services: app.services.modes,
    };
    sendJson(res, 200, body);
  });
}
