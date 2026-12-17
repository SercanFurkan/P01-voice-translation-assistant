import type { CreateSpeechServices, ServiceModes, SpeechServices } from '@p01/shared';
import { parseSpeechEnv } from './env';
import type { EnvMap, SpeechEnv } from './env';
import { MockSttProvider } from './stt/mock/mock-stt-provider';
import { MockTranslator } from './translate/mock-translator';
import { ClaudeNotesGenerator } from './notes/claude-notes-generator';
import { ClaudeLiveNotesUpdater } from './notes/claude-live-notes';
import { ClaudeNotesTranslator } from './notes/claude-notes-translator';
import { MockNotesGenerator } from './notes/mock-notes-generator';
import { MockLiveNotesUpdater } from './notes/mock-live-notes';
import { MockNotesTranslator } from './notes/mock-notes-translator';
import { ClaudeTranslator } from './translate/claude-translator';
import { SonioxSttProvider } from './stt/soniox/provider';
import { SonioxAsyncDiarizer } from './stt/soniox/async-diarizer';

export { isProviderError } from './errors';
export { MockSttProvider } from './stt/mock/mock-stt-provider';
export { MockTranslator } from './translate/mock-translator';
export { MockNotesGenerator } from './notes/mock-notes-generator';
export { MockLiveNotesUpdater } from './notes/mock-live-notes';
export { MockNotesTranslator } from './notes/mock-notes-translator';

/**
 * Factory for the real services; replaced by the real implementations as S3–S5 land.
 * (Kept as plain functions so tests can verify selection without any network.)
 */
function createRealStt(env: SpeechEnv): SpeechServices['stt'] {
  return new SonioxSttProvider({
    apiKey: env.sonioxApiKey as string,
    model: env.sonioxModel,
    wsUrl: env.sonioxWsUrl,
    ...(env.endpointSensitivity !== undefined ? { endpointSensitivity: env.endpointSensitivity } : {}),
    ...(env.endpointLatencyLevel !== undefined ? { endpointLatencyLevel: env.endpointLatencyLevel } : {}),
    turnGapMs: env.turnGapMs,
  });
}
function createRealTranslator(env: SpeechEnv): SpeechServices['translator'] {
  return ClaudeTranslator.fromApiKey(env.anthropicApiKey as string, {
    model: env.translationModel,
    timeoutMs: env.translationTimeoutMs,
  });
}
function createRealNotes(env: SpeechEnv): SpeechServices['notes'] {
  return ClaudeNotesGenerator.fromApiKey(env.anthropicApiKey as string, {
    model: env.summaryModel,
    effort: env.summaryEffort,
    timeoutMs: env.summaryTimeoutMs,
  });
}

function createRealLiveNotes(env: SpeechEnv): SpeechServices['liveNotes'] {
  return ClaudeLiveNotesUpdater.fromApiKey(env.anthropicApiKey as string, {
    model: env.liveNotesModel,
    timeoutMs: env.liveNotesTimeoutMs,
  });
}

function createRealNotesTranslator(env: SpeechEnv): SpeechServices['notesTranslator'] {
  return ClaudeNotesTranslator.fromApiKey(env.anthropicApiKey as string, {
    model: env.translationModel,
    timeoutMs: env.notesTranslationTimeoutMs,
  });
}

/**
 * Picks real vs mock per service. MOCK_MODE=true -> all mock; otherwise a service is mock iff
 * its key (SONIOX_API_KEY for STT, ANTHROPIC_API_KEY for the LLM services) is missing.
 * Keys are read only from `env`; they are never logged or included in errors.
 */
export const createSpeechServices: CreateSpeechServices = (env: EnvMap): SpeechServices => {
  const cfg = parseSpeechEnv(env);
  const realStt = !cfg.mockMode && cfg.sonioxApiKey !== undefined;
  const realLlm = !cfg.mockMode && cfg.anthropicApiKey !== undefined;

  const stt = realStt ? createRealStt(cfg) : new MockSttProvider({ faults: cfg.mockFaults });
  const translator = realLlm ? createRealTranslator(cfg) : new MockTranslator({ faults: cfg.mockFaults });
  const notes = realLlm ? createRealNotes(cfg) : new MockNotesGenerator({ faults: cfg.mockFaults });
  const liveNotes = realLlm ? createRealLiveNotes(cfg) : new MockLiveNotesUpdater({ faults: cfg.mockFaults });
  const notesTranslator = realLlm ? createRealNotesTranslator(cfg) : new MockNotesTranslator({ faults: cfg.mockFaults });

  const modes: ServiceModes = {
    stt: { provider: stt.name, mode: realStt ? 'real' : 'mock' },
    translator: { model: translator.model, mode: realLlm ? 'real' : 'mock' },
    notes: { model: notes.model, mode: realLlm ? 'real' : 'mock' },
    liveNotes: { model: liveNotes.model, mode: realLlm ? 'real' : 'mock', enabled: cfg.liveNotes },
  };
  // The post-meeting speaker pass exists only with a real speech key (ARCHITECTURE §17.13): mock mode keeps no audio.
  const postDiarizer = realStt
    ? new SonioxAsyncDiarizer({ apiKey: cfg.sonioxApiKey as string, model: cfg.sonioxAsyncModel, apiUrl: cfg.sonioxApiUrl })
    : undefined;
  return { stt, translator, notes, liveNotes, notesTranslator, modes, ...(postDiarizer ? { postDiarizer } : {}) };
};
