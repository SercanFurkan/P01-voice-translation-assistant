import type { MeetingNotes, MockFaults, NoteItem, NotesCallOptions, NotesGenerator, NotesRequest } from '@p01/shared';
import { SpeechError } from '../errors';
import { notesAbortedError, sleepAbortable } from './abortable';
import { withBookmarkMoments } from './bookmarks';
import { buildAttribution, speakerNameOf } from './speakers';

export const MOCK_NOTES_MODEL = 'mock';

export interface MockNotesGeneratorOptions {
  faults?: MockFaults;
}

/**
 * Deterministic offline final-notes generator (ARCHITECTURE §12.11). Output depends only on the request:
 * `generatedAt = request.endedAt`. Zero segments -> TRANSCRIPT_EMPTY (before any fault or delay).
 * In speaker attribution mode (`request.speakers` non-empty and used by a segment, ARCHITECTURE §17.4) the action item
 * gets `ownerSpeakerId` = the last segment's speaker (and `owner` = its prompt name) and `decisions[0].speakerIds` =
 * the first segment's speaker. Otherwise the output is unchanged.
 * Faults: `notesDelayMs` (abortable delay), `notesError` (rejects with that code after the delay).
 */
export class MockNotesGenerator implements NotesGenerator {
  readonly model = MOCK_NOTES_MODEL;
  private readonly faults: MockFaults;

  constructor(options: MockNotesGeneratorOptions = {}) {
    this.faults = options.faults ?? {};
  }

  async generate(request: NotesRequest, options: NotesCallOptions = {}): Promise<MeetingNotes> {
    if (options.signal?.aborted) throw notesAbortedError();
    const segments = request.segments;
    const first = segments[0];
    if (!first) {
      throw new SpeechError('TRANSCRIPT_EMPTY', 'Nothing was transcribed, so there are no notes to write', {
        retryable: false,
      });
    }
    if (this.faults.notesDelayMs) await sleepAbortable(this.faults.notesDelayMs, options.signal);
    if (this.faults.notesError) {
      throw new SpeechError(this.faults.notesError, `Mock notes failed (${this.faults.notesError})`);
    }
    const last = segments[segments.length - 1] ?? first;
    const head = segments.slice(0, 3);
    const keyPoints: NoteItem[] = head.map((s) => ({ text: s.text, sourceSegmentIds: [s.id] }));
    options.onUsage?.({ inputTokens: 0, outputTokens: 0 });
    const attribution = buildAttribution(request.speakers, segments);
    const firstName = attribution ? speakerNameOf(attribution, first.speakerId) : undefined;
    const lastName = attribution ? speakerNameOf(attribution, last.speakerId) : undefined;
    // Always at least one moment: the decision at the first segment, and the follow-up at the last one when it is a different line.
    // The user's bookmarks (§22.4) get one moment each, like the real generator.
    const moments = withBookmarkMoments(
      [
        { text: `Mock decision based on: ${first.text}`, kind: 'decision', atMs: first.startMs, sourceSegmentIds: [first.id] },
        ...(last.id !== first.id ? [{ text: `Mock follow-up: ${last.text}`, kind: 'action' as const, atMs: last.startMs, sourceSegmentIds: [last.id] }] : []),
      ],
      request.bookmarks,
      segments,
    );
    return {
      sessionId: request.sessionId,
      kind: 'final',
      language: request.language,
      origin: 'generated',
      translatedFrom: null,
      title: 'Mock notes',
      overview: `Mock overview of ${segments.length} segment(s): ${head.map((s) => s.text).join(' ')}`,
      keywords: ['mock', 'meeting', 'notes'],
      keyPoints,
      decisions: [
        {
          text: `Mock decision based on: ${first.text}`,
          sourceSegmentIds: [first.id],
          ...(firstName !== undefined && first.speakerId !== undefined ? { speakerIds: [first.speakerId] } : {}),
        },
      ],
      actionItems: [
        {
          owner: lastName ?? 'Mock owner',
          task: `Follow up on: ${last.text}`,
          due: null,
          sourceSegmentIds: [last.id],
          ...(lastName !== undefined && last.speakerId !== undefined ? { ownerSpeakerId: last.speakerId } : {}),
        },
      ],
      openQuestions: [{ text: `Mock open question about: ${last.text}`, sourceSegmentIds: [last.id] }],
      ...(moments ? { moments } : {}),
      coveredSegmentCount: segments.length,
      generatedAt: request.endedAt,
      model: this.model,
    };
  }
}
