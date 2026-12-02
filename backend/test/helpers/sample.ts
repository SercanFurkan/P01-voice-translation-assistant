import type { MeetingNotes, NotesInfo, SessionConfig, TranscriptSegment } from '@p01/shared';
import type { SessionView } from '../../src/session/view';

export const SAMPLE_ID = '7f3c9a1b-0000-4000-8000-000000000001';

export const SAMPLE_CONFIG: SessionConfig = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  notesLanguages: ['tr', 'en'],
  audioSources: ['mic', 'tab'],
  translatePartials: false,
  liveNotes: true,
};

function seg(
  n: number,
  startMs: number,
  endMs: number,
  text: string,
  language: TranscriptSegment['language'],
  translation: TranscriptSegment['translation'],
): TranscriptSegment {
  return {
    id: `seg-${String(n).padStart(6, '0')}`,
    index: n - 1,
    text,
    language,
    startMs,
    endMs,
    source: 'mixed',
    translation,
    finalizedAt: '2026-11-20T14:03:10.000Z',
  };
}

export const SAMPLE_SEGMENTS: TranscriptSegment[] = [
  seg(1, 5_000, 8_000, 'Merhaba, herkese günaydın.', 'tr', { status: 'done', language: 'en', text: 'Hello, good morning everyone.' }),
  seg(2, 9_400, 12_000, 'Thanks, shall we start?', 'en', { status: 'done', language: 'tr', text: 'Teşekkürler, başlayalım mı?' }),
  seg(3, 61_000, 64_000, 'Bu cümlenin çevirisi başarısız oldu.', 'tr', {
    status: 'failed',
    language: 'en',
    text: null,
    error: { code: 'TRANSLATION_TIMEOUT', message: 'timeout', retryable: true },
  }),
  seg(4, 3_725_000, 3_728_000, 'Only English here.', 'en', { status: 'skipped', language: 'en', text: null }),
  seg(5, 3_730_000, 3_733_000, 'Ve bu hâlâ bekliyor.', 'tr', { status: 'pending', language: 'en', text: null }),
  seg(6, 3_740_000, 3_742_000, 'Belirsiz dil\nikinci satır', null, { status: 'done', language: 'en', text: 'Unknown language\nsecond line' }),
];

/** Primary notes (tr), generated. */
export const SAMPLE_NOTES_TR: MeetingNotes = {
  sessionId: SAMPLE_ID,
  kind: 'final',
  language: 'tr',
  origin: 'generated',
  translatedFrom: null,
  title: 'Sürüm planlaması',
  overview: 'Ekip cuma günü yayına çıkmayı kararlaştırdı.\nDokümantasyon hâlâ açık.',
  keyPoints: [
    { text: 'Testler tamamlandı', sourceSegmentIds: ['seg-000001'] },
    { text: 'Kritik hata yok', sourceSegmentIds: [] },
  ],
  decisions: [{ text: 'Sürüm 2 cuma günü yayınlanacak', sourceSegmentIds: ['seg-000003', 'seg-000001'] }],
  actionItems: [
    { owner: 'Ahmet', task: 'Kılavuzu | dokümanı güncelle', due: '2026-11-27', sourceSegmentIds: ['seg-000004'] },
    { owner: null, task: 'Notları gönder', due: null, sourceSegmentIds: [] },
  ],
  openQuestions: [{ text: 'Avrupa lansmanı aynı gün mü?', sourceSegmentIds: ['seg-000006'] }],
  coveredSegmentCount: 6,
  generatedAt: '2026-11-20T15:00:00.000Z',
  model: 'claude-opus-5-5',
};

/** Translated variant (en). */
export const SAMPLE_NOTES_EN: MeetingNotes = {
  ...SAMPLE_NOTES_TR,
  language: 'en',
  origin: 'translated',
  translatedFrom: 'tr',
  title: 'Release planning',
  overview: 'The team agreed to ship on Friday.\nDocumentation is still open.',
  keyPoints: [
    { text: 'Tests are complete', sourceSegmentIds: ['seg-000001'] },
    { text: 'No critical bugs', sourceSegmentIds: [] },
  ],
  decisions: [{ text: 'Ship version 2 on Friday', sourceSegmentIds: ['seg-000003', 'seg-000001'] }],
  actionItems: [
    { owner: 'Ahmet', task: 'Update the docs | user guide', due: '2026-11-27', sourceSegmentIds: ['seg-000004'] },
    { owner: null, task: 'Send the notes', due: null, sourceSegmentIds: [] },
  ],
  openQuestions: [{ text: 'Will the European launch be the same day?', sourceSegmentIds: ['seg-000006'] }],
  model: 'claude-haiku-5-5',
};

export const SAMPLE_LIVE: MeetingNotes = {
  ...SAMPLE_NOTES_TR,
  kind: 'live',
  title: 'Canlı notlar',
  coveredSegmentCount: 3,
  model: 'claude-haiku-5-5',
};

export const READY_INFO: NotesInfo = {
  variants: [
    { language: 'tr', origin: 'generated', status: 'ready', error: null },
    { language: 'en', origin: 'translated', status: 'ready', error: null },
  ],
};

export const NOT_STARTED_INFO: NotesInfo = {
  variants: [
    { language: 'tr', origin: 'generated', status: 'not_started', error: null },
    { language: 'en', origin: 'translated', status: 'not_started', error: null },
  ],
};

export function sampleView(over: Partial<SessionView> = {}): SessionView {
  return {
    sessionId: SAMPLE_ID,
    state: 'ended',
    config: SAMPLE_CONFIG,
    startedAt: '2026-11-20T14:03:00.000Z',
    endedAt: '2026-11-20T14:45:10.000Z',
    endReason: null,
    durationMs: 2_530_000,
    segments: structuredClone(SAMPLE_SEGMENTS),
    notes: structuredClone(NOT_STARTED_INFO),
    liveNotes: null,
    finalNotes: [],
    speakers: [],
    speakersRevision: 0,
    ...over,
  };
}
