import type {
  MeetingSummary,
  ServiceModes,
  SpeechServices,
  SttProvider,
  Summarizer,
  Translator,
} from '@p01/shared';

export const FAKE_MODES: ServiceModes = {
  stt: { provider: 'fake', mode: 'mock' },
  translator: { model: 'fake-translator', mode: 'mock' },
  summarizer: { model: 'fake-summarizer', mode: 'mock' },
};

/** Minimal services that never touch the network; individual tests override parts. */
export function createFakeServices(overrides: Partial<SpeechServices> = {}): SpeechServices {
  const stt: SttProvider = {
    name: 'fake',
    async openStream() {
      throw new Error('fake stt: openStream not configured for this test');
    },
  };
  const translator: Translator = {
    model: 'fake-translator',
    async translate(req) {
      return {
        segmentId: req.segmentId,
        text: `[${req.targetLanguage}] ${req.text}`,
        targetLanguage: req.targetLanguage,
        model: 'fake-translator',
        latencyMs: 1,
      };
    },
  };
  const summarizer: Summarizer = {
    model: 'fake-summarizer',
    async summarize(req): Promise<MeetingSummary> {
      return {
        sessionId: req.sessionId,
        language: req.language,
        title: 'Fake',
        overview: 'Fake overview.',
        keyPoints: [],
        decisions: [],
        actionItems: [],
        generatedAt: new Date().toISOString(),
        model: 'fake-summarizer',
      };
    },
  };
  return { stt, translator, summarizer, modes: FAKE_MODES, ...overrides };
}
