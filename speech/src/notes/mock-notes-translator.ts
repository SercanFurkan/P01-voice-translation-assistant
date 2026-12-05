import type {
  ActionItem,
  MeetingNotes,
  MockFaults,
  NoteItem,
  NotesCallOptions,
  NotesTranslationRequest,
  NotesTranslator,
} from '@p01/shared';
import { SpeechError } from '../errors';
import { notesAbortedError } from './abortable';

export const MOCK_NOTES_TRANSLATOR_MODEL = 'mock-translator';
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/u;

export interface MockNotesTranslatorOptions {
  faults?: MockFaults;
}

/**
 * Deterministic offline notes translator (ARCHITECTURE §12.11): copies the structure and prefixes every
 * translatable string with "[<lang>] ". Owners, ISO dues and speaker ids are kept; `generatedAt` is copied.
 * Fault: `notesTranslateError` rejects every call with that code.
 */
export class MockNotesTranslator implements NotesTranslator {
  readonly model = MOCK_NOTES_TRANSLATOR_MODEL;
  private readonly faults: MockFaults;

  constructor(options: MockNotesTranslatorOptions = {}) {
    this.faults = options.faults ?? {};
  }

  async translateNotes(request: NotesTranslationRequest, options: NotesCallOptions = {}): Promise<MeetingNotes> {
    if (options.signal?.aborted) throw notesAbortedError('NOTES_TRANSLATION_FAILED');
    if (this.faults.notesTranslateError) {
      throw new SpeechError(
        this.faults.notesTranslateError,
        `Mock notes translation failed (${this.faults.notesTranslateError})`,
      );
    }
    const { notes, targetLanguage } = request;
    const tag = (text: string): string => `[${targetLanguage}] ${text}`;
    const item = (i: NoteItem): NoteItem => ({
      text: tag(i.text),
      sourceSegmentIds: [...i.sourceSegmentIds],
      ...(i.speakerIds ? { speakerIds: [...i.speakerIds] } : {}),
    });
    const action = (a: ActionItem): ActionItem => ({
      owner: a.owner,
      task: tag(a.task),
      due: a.due === null || ISO_DATE.test(a.due) ? a.due : tag(a.due),
      sourceSegmentIds: [...a.sourceSegmentIds],
      ...(a.ownerSpeakerId !== undefined ? { ownerSpeakerId: a.ownerSpeakerId } : {}),
    });
    options.onUsage?.({ inputTokens: 0, outputTokens: 0 });
    return {
      sessionId: notes.sessionId,
      kind: notes.kind,
      language: targetLanguage,
      origin: 'translated',
      translatedFrom: notes.language,
      title: tag(notes.title),
      overview: tag(notes.overview),
      ...(notes.keywords ? { keywords: notes.keywords.map(tag) } : {}),
      keyPoints: notes.keyPoints.map(item),
      decisions: notes.decisions.map(item),
      actionItems: notes.actionItems.map(action),
      openQuestions: notes.openQuestions.map(item),
      ...(notes.moments ? { moments: notes.moments.map((m) => ({ text: tag(m.text), kind: m.kind, atMs: m.atMs, sourceSegmentIds: [...m.sourceSegmentIds] })) } : {}),
      coveredSegmentCount: notes.coveredSegmentCount,
      generatedAt: notes.generatedAt,
      model: this.model,
    };
  }
}
