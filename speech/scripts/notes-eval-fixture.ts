/**
 * Synthetic 10-minute, 3-speaker meeting with KNOWN action item owners, used by `notes-eval.ts --speakers`
 * (ARCHITECTURE §15.9 KS3). Pure and offline: also used by unit tests. No real people or data.
 */
import type { ActionItem, SessionConfig, Speaker, TranscriptSegment } from '@p01/shared';

export interface OwnerExpectation {
  /** Matches the task text of the action item this expectation is about. */
  task: RegExp;
  /** Speaker that must own it; null = nobody committed, so the item must have no owner speaker. */
  speakerId: string | null;
  label: string;
}

export interface SpeakerFixture {
  config: SessionConfig;
  startedAt: string;
  endedAt: string;
  segments: TranscriptSegment[];
  speakers: Speaker[];
  expectations: OwnerExpectation[];
}

const SEGMENT_MS = 6000;

const speaker = (ordinal: number, name: string): Speaker => ({
  id: `spk-${ordinal}`,
  ordinal,
  label: `Speaker ${ordinal}`,
  displayName: name,
  origin: 'manual',
  mergedInto: null,
});

type Turn = readonly [speakerOrdinal: 1 | 2 | 3, language: 'tr' | 'en', text: string];

/** Scripted turns (positions are spread over the meeting); the filler lines between them carry no commitments. */
const CORE: readonly Turn[] = [
  [1, 'tr', 'Günaydın herkese, bugün Aralık lansmanının kapsamını ve bütçesini konuşacağız.'],
  [2, 'en', 'Thanks. First, the beta feedback: users love the product but keep asking for export.'],
  [1, 'tr', 'Dışa aktarma özelliğini ilk sürüme almaya karar verdik.'],
  [3, 'en', 'Agreed. And the launch date is fixed for December 15.'],
  [1, 'en', 'I will prepare the pricing draft by next Friday.'],
  [2, 'tr', 'Ben altyapı maliyetlerini kontrol edip salı günü raporlayacağım.'],
  [3, 'en', 'What about the European launch? We have not decided if it happens on the same day.'],
  [3, 'en', "I'll send the contract to the legal team on Wednesday."],
  [1, 'en', 'Mehmet, can you update the launch checklist before the review?'],
  [2, 'en', 'Sure, I will do that tomorrow.'],
  [2, 'tr', 'Etkinlik salonunu birinin ayırtması gerekiyor ama kimse sahiplenmedi.'],
  [3, 'en', 'The marketing budget is capped at forty thousand euros for the quarter.'],
];

const FILLER: readonly Turn[] = [
  [1, 'en', 'Right, that makes sense to me.'],
  [2, 'tr', 'Evet, bu konuda aynı fikirdeyim.'],
  [3, 'en', 'Let us keep an eye on that during the next weeks.'],
  [1, 'tr', 'Bunu bir sonraki toplantıda tekrar gözden geçirelim.'],
  [2, 'en', 'The numbers look stable compared to last month.'],
  [3, 'tr', 'Müşteri tarafından gelen geri bildirimler genelde olumlu.'],
];

export function makeSpeakerFixture(segmentCount = 100): SpeakerFixture {
  const startedAt = '2026-11-20T14:03:00.000Z';
  const base = Date.parse(startedAt);
  const spacing = Math.floor(segmentCount / CORE.length);
  const segments: TranscriptSegment[] = [];
  let core = 0;
  for (let i = 0; i < segmentCount; i++) {
    const useCore = core < CORE.length && i === core * spacing;
    const turn = useCore ? (CORE[core++] as Turn) : (FILLER[i % FILLER.length] as Turn);
    const [ordinal, language, text] = turn;
    segments.push({
      id: `seg-${i}`,
      index: i,
      text,
      language,
      startMs: i * SEGMENT_MS,
      endMs: i * SEGMENT_MS + SEGMENT_MS - 1000,
      source: 'mixed',
      translation: null,
      finalizedAt: new Date(base + i * SEGMENT_MS).toISOString(),
      speakerId: `spk-${ordinal}`,
    } as TranscriptSegment);
  }
  return {
    config: {
      sourceLanguage: 'tr',
      targetLanguage: 'en',
      bidirectional: true,
      notesLanguages: ['tr', 'en'],
      audioSources: ['mic'],
      translatePartials: false,
      liveNotes: true,
      diarization: true,
    },
    startedAt,
    endedAt: new Date(base + segmentCount * SEGMENT_MS).toISOString(),
    segments,
    speakers: [speaker(1, 'Ayşe'), speaker(2, 'Mehmet'), speaker(3, 'Zeynep')],
    expectations: [
      { task: /pricing|fiyat/iu, speakerId: 'spk-1', label: 'pricing draft -> Ayşe (self-committed)' },
      { task: /infrastructure|altyapı|maliyet/iu, speakerId: 'spk-2', label: 'infrastructure costs -> Mehmet (self-committed)' },
      { task: /contract|legal|sözleşme|hukuk/iu, speakerId: 'spk-3', label: 'contract -> Zeynep (self-committed)' },
      { task: /checklist|kontrol listesi/iu, speakerId: 'spk-2', label: 'launch checklist -> Mehmet (assigned, accepted)' },
      { task: /venue|salon|hall/iu, speakerId: null, label: 'event hall -> nobody (no one took it)' },
    ],
  };
}

export interface OwnerScore {
  expected: number;
  found: number;
  correct: number;
  lines: string[];
}

/**
 * Owner accuracy: for each expectation the first action item whose task matches is judged. A `null` expectation is
 * correct when the item has no `ownerSpeakerId` (or when the model left the item out: nothing was invented).
 */
export function scoreOwners(actionItems: readonly ActionItem[], expectations: readonly OwnerExpectation[]): OwnerScore {
  let found = 0;
  let correct = 0;
  const lines: string[] = [];
  for (const e of expectations) {
    const item = actionItems.find((a) => e.task.test(a.task));
    if (item) found++;
    const got = item?.ownerSpeakerId ?? null;
    const ok = e.speakerId === null ? got === null : got === e.speakerId;
    if (ok && (item !== undefined || e.speakerId === null)) correct++;
    lines.push(`${ok ? 'ok  ' : 'FAIL'} ${e.label}: ${item ? `got ${got ?? 'no owner speaker'} (owner "${item.owner ?? '-'}")` : 'no such action item'}`);
  }
  return { expected: expectations.length, found, correct, lines };
}

/**
 * Same judgement without speaker ids (the baseline call without speakers): the owner NAME must contain the expected
 * speaker's display name; a null expectation is correct when the owner is empty or the item is absent.
 */
export function scoreOwnerNames(
  actionItems: readonly ActionItem[],
  expectations: readonly OwnerExpectation[],
  speakers: readonly Speaker[],
): OwnerScore {
  let found = 0;
  let correct = 0;
  const lines: string[] = [];
  for (const e of expectations) {
    const item = actionItems.find((a) => e.task.test(a.task));
    if (item) found++;
    const want = e.speakerId === null ? null : (speakers.find((x) => x.id === e.speakerId)?.displayName ?? null);
    const got = item?.owner?.trim() || null;
    const ok = want === null ? got === null : got !== null && got.toLowerCase().includes(want.toLowerCase());
    if (ok && (item !== undefined || want === null)) correct++;
    lines.push(`${ok ? 'ok  ' : 'FAIL'} ${e.label}: ${item ? `owner "${got ?? '-'}"` : 'no such action item'}`);
  }
  return { expected: expectations.length, found, correct, lines };
}

