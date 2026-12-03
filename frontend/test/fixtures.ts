import type {
  ConfigResponse,
  MeetingNotes,
  NotesInfo,
  ServiceModes,
  SessionConfig,
  SessionStartedMessage,
  TranscriptDownloads,
  TranscriptSegment,
  LanguageCode,
  Speaker,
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
  notes: { model: 'claude-opus-5-5', mode: 'real' },
  liveNotes: { model: 'claude-haiku-5-5', mode: 'real', enabled: true },
};

export const mockServices: ServiceModes = {
  stt: { provider: 'mock', mode: 'mock' },
  translator: { model: 'mock', mode: 'mock' },
  notes: { model: 'mock', mode: 'mock' },
  liveNotes: { model: 'mock', mode: 'mock', enabled: true },
};

export const downloads: TranscriptDownloads = {
  markdown: '/api/sessions/s1/transcript?format=md',
  text: '/api/sessions/s1/transcript?format=txt',
  notes: '/api/sessions/s1/notes?format=md',
};

export const sessionConfig: SessionConfig = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  notesLanguages: ['tr'],
  audioSources: ['mic'],
  translatePartials: false,
  liveNotes: true,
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
  protocolVersion: 2,
  languages: LANGUAGES,
  defaults: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, notesLanguage: 'tr' },
  audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1, frameDurationMs: 100 },
  features: { translatePartials: false, liveNotes: true },
  limits: { maxSessionMinutes: 240, resumeGraceMs: 60000, liveNotesIntervalMs: 180000 },
  services,
};

export const notes: MeetingNotes = {
  sessionId: 's1',
  kind: 'final',
  language: 'tr',
  origin: 'generated',
  translatedFrom: null,
  title: 'Lansman planı',
  overview: 'Ekip lansman tarihi üzerinde anlaştı.',
  keyPoints: [{ text: 'Lansman takvimde', sourceSegmentIds: ['seg-000001'] }],
  decisions: [{ text: 'Lansman 1 Aralık', sourceSegmentIds: ['seg-000001'] }],
  actionItems: [
    { owner: 'Ayşe', task: 'Duyuruyu hazırla', due: 'önümüzdeki cuma', sourceSegmentIds: ['seg-000002'] },
    { owner: null, task: 'Toplantı odasını ayır', due: null, sourceSegmentIds: [] },
  ],
  openQuestions: [{ text: 'Kurumsal paket fiyatı ne olacak?', sourceSegmentIds: [] }],
  coveredSegmentCount: 3,
  generatedAt: '2026-11-20T15:00:00.000Z',
  model: 'claude-opus-5-5',
};

export const notesEn: MeetingNotes = {
  ...notes,
  language: 'en',
  origin: 'translated',
  translatedFrom: 'tr',
  title: 'Launch planning',
  overview: 'The team agreed on the launch date.',
  keyPoints: [{ text: 'Launch is on track', sourceSegmentIds: ['seg-000001'] }],
  decisions: [{ text: 'Launch on Dec 1', sourceSegmentIds: ['seg-000001'] }],
  actionItems: [
    { owner: 'Ayşe', task: 'Prepare the announcement', due: 'next Friday', sourceSegmentIds: ['seg-000002'] },
    { owner: null, task: 'Book the room', due: null, sourceSegmentIds: [] },
  ],
  openQuestions: [{ text: 'What will the enterprise package cost?', sourceSegmentIds: [] }],
  model: 'claude-haiku-5-5',
};

export const liveNotes: MeetingNotes = {
  ...notes,
  kind: 'live',
  title: 'Taslak',
  overview: 'Toplantı devam ediyor.',
  keyPoints: [{ text: 'Takvim gözden geçirildi', sourceSegmentIds: [] }],
  decisions: [],
  actionItems: [],
  openQuestions: [],
  coveredSegmentCount: 1,
  model: 'claude-haiku-5-5',
};

export const readyInfo: NotesInfo = { variants: [{ language: 'tr', origin: 'generated', status: 'ready', error: null }] };
export const pendingInfo: NotesInfo = { variants: [{ language: 'tr', origin: 'generated', status: 'pending', error: null }] };
export const bothInfo: NotesInfo = {
  variants: [
    { language: 'tr', origin: 'generated', status: 'ready', error: null },
    { language: 'en', origin: 'translated', status: 'ready', error: null },
  ],
};

/** A diarization speaker `spk-<n>` ("Speaker <n>"), as the server sends it. */
export function speaker(n: number, over: Partial<Speaker> = {}): Speaker {
  return {
    id: `spk-${n}`,
    ordinal: n,
    label: `Speaker ${n}`,
    displayName: null,
    origin: 'diarization',
    mergedInto: null,
    ...over,
  };
}
