import type { CreateSpeechServices, ServiceModes, SpeechServices } from '@p01/shared';
import { parseSpeechEnv } from './env';
import type { EnvMap, SpeechEnv } from './env';
import { MockSttProvider } from './stt/mock/mock-stt-provider';
import { MockTranslator } from './translate/mock-translator';
import { MockSummarizer } from './summary/mock-summarizer';
import { SpeechError } from './errors';
import { SonioxSttProvider } from './stt/soniox/provider';

export { isProviderError, SpeechError } from './errors';
export { MockSttProvider } from './stt/mock/mock-stt-provider';
export { MockTranslator } from './translate/mock-translator';
export { MockSummarizer } from './summary/mock-summarizer';

/**
 * Factory for the real services; replaced by the real implementations as S3–S5 land.
 * (Kept as plain functions so tests can verify selection without any network.)
 */
function createRealStt(env: SpeechEnv): SpeechServices['stt'] {
  return new SonioxSttProvider({
    apiKey: env.sonioxApiKey as string,
    model: env.sonioxModel,
    wsUrl: env.sonioxWsUrl,
  });
}
function createRealTranslator(env: SpeechEnv): SpeechServices['translator'] {
  void env;
  throw new SpeechError('INTERNAL_ERROR', 'Real Claude translator is not implemented yet', { retryable: false });
}
function createRealSummarizer(env: SpeechEnv): SpeechServices['summarizer'] {
  void env;
  throw new SpeechError('INTERNAL_ERROR', 'Real Claude summarizer is not implemented yet', { retryable: false });
}

/**
 * Picks real vs mock per service. MOCK_MODE=true -> all mock; otherwise a service is mock iff
 * its key (SONIOX_API_KEY for STT, ANTHROPIC_API_KEY for translator + summarizer) is missing.
 * Keys are read only from `env`; they are never logged or included in errors.
 */
export const createSpeechServices: CreateSpeechServices = (env: EnvMap): SpeechServices => {
  const cfg = parseSpeechEnv(env);
  const realStt = !cfg.mockMode && cfg.sonioxApiKey !== undefined;
  const realLlm = !cfg.mockMode && cfg.anthropicApiKey !== undefined;

  const stt = realStt ? createRealStt(cfg) : new MockSttProvider({ faults: cfg.mockFaults });
  const translator = realLlm ? createRealTranslator(cfg) : new MockTranslator({ faults: cfg.mockFaults });
  const summarizer = realLlm ? createRealSummarizer(cfg) : new MockSummarizer({ faults: cfg.mockFaults });

  const modes: ServiceModes = {
    stt: { provider: stt.name, mode: realStt ? 'real' : 'mock' },
    translator: { model: translator.model, mode: realLlm ? 'real' : 'mock' },
    summarizer: { model: summarizer.model, mode: realLlm ? 'real' : 'mock' },
  };
  return { stt, translator, summarizer, modes };
};
