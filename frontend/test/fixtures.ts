import type {
  ConfigResponse,
  MeetingSummary,
  ServiceModes,
  SessionConfig,
  SessionStartedMessage,
  TranscriptDownloads,
  TranscriptSegment,
  LanguageCode,
} from '@p01/shared';
import { LANGUAGES } from '@p01/shared';

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

export const services: ServiceModes = {
  stt: { provider: 'soniox', mode: 'real' },
  translator: { model: 'claude-haiku-5-5', mode: 'real' },
  summarizer: { model: 'claude-opus-5-5', mode: 'real' },
};

export const mockServices: ServiceModes = {
  stt: { provider: 'mock', mode: 'mock' },
  translator: { model: 'mock', mode: 'mock' },
  summarizer: { model: 'mock', mode: 'mock' },
};

export const downloads: TranscriptDownloads = {
  markdown: '/api/sessions/s1/transcript?format=md',
  text: '/api/sessions/s1/transcript?format=txt',
};

export const sessionConfig: SessionConfig = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  summaryLanguage: 'en',
  audioSources: ['mic'],
  translatePartials: false,
};

export const startedMessage: SessionStartedMessage = {
  type: 'session.started',
  sessionId: 's1',
  resumeToken: 'tok',
  config: sessionConfig,
  startedAt: '2026-11-20T14:00:00.000Z',
  services,
  downloads,
};

export function segment(
  index: number,
  over: Partial<TranscriptSegment> & { lang?: LanguageCode | null } = {},
): TranscriptSegment {
  const { lang, ...rest } = over;
  return {
    id: `seg-${String(index + 1).padStart(6, '0')}`,
    index,
    text: `sentence ${index}`,
    language: lang === undefined ? 'tr' : lang,
    startMs: index * 3000,
    endMs: index * 3000 + 2500,
    source: 'mixed',
    translation: { status: 'pending', language: 'en', text: null },
    finalizedAt: '2026-11-20T14:00:03.000Z',
    ...rest,
  };
}

export const configResponse: ConfigResponse = {
  protocolVersion: 1,
  languages: LANGUAGES,
  defaults: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true },
  audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1, frameDurationMs: 100 },
  features: { translatePartials: false },
  limits: { maxSessionMinutes: 240, resumeGraceMs: 60000 },
  services,
};

export const summary: MeetingSummary = {
  sessionId: 's1',
  language: 'en',
  title: 'Launch planning',
  overview: 'The team agreed on the launch date.',
  keyPoints: ['Launch is on track'],
  decisions: [{ text: 'Launch on Dec 1', sourceSegmentIds: ['seg-000001'] }],
  actionItems: [
    { owner: 'Ayşe', task: 'Prepare the announcement', due: 'next Friday', sourceSegmentIds: [] },
    { owner: null, task: 'Book the room', due: null, sourceSegmentIds: [] },
  ],
  generatedAt: '2026-11-20T15:00:00.000Z',
  model: 'claude-opus-5-5',
};
