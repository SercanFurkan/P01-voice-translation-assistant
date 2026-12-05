import type { LiveNotesRequest, LiveNotesUpdater, MeetingNotes, MockFaults, NotesCallOptions } from '@p01/shared';
import { SpeechError } from '../errors';
import { notesAbortedError } from './abortable';
import { withBookmarkMoments } from './bookmarks';
import { buildAttribution, speakerNameOf } from './speakers';
import { MOCK_NOTES_MODEL } from './mock-notes-generator';

export interface MockLiveNotesUpdaterOptions {
  faults?: MockFaults;
}

/**
 * Deterministic offline live-notes updater (ARCHITECTURE §12.11). No wall clock:
 * `generatedAt = startedAt + last segment endMs`.
 * In speaker attribution mode (ARCHITECTURE §17.4) it adds one decision and one action item attributed to the first and
 * last segment's speaker, like MockNotesGenerator; otherwise the output is unchanged.
 * Faults (counted per update() call): `liveNotesError` rejects every call with that code;
 * `liveNotesFailEvery` N makes every Nth call reject with a retryable NOTES_FAILED.
 */
export class MockLiveNotesUpdater implements LiveNotesUpdater {
  readonly model = MOCK_NOTES_MODEL;
  private readonly faults: MockFaults;
  private calls = 0;

  constructor(options: MockLiveNotesUpdaterOptions = {}) {
    this.faults = options.faults ?? {};
  }

  async update(request: LiveNotesRequest, options: NotesCallOptions = {}): Promise<MeetingNotes> {
    const callNumber = ++this.calls;
    if (options.signal?.aborted) throw notesAbortedError();
    if (this.faults.liveNotesError) {
      throw new SpeechError(this.faults.liveNotesError, `Mock live notes failed (${this.faults.liveNotesError})`);
    }
    const failEvery = this.faults.liveNotesFailEvery;
    if (failEvery && callNumber % failEvery === 0) {
      throw new SpeechError('NOTES_FAILED', 'Mock live notes failed (injected fault)', { retryable: true });
    }
    const segments = request.segments;
    const last = segments[segments.length - 1];
    const startedAtMs = Date.parse(request.startedAt);
    const generatedAt = new Date((Number.isNaN(startedAtMs) ? 0 : startedAtMs) + (last?.endMs ?? 0)).toISOString();
    const tail = segments.slice(-5);
    const first = segments[0];
    const attribution = buildAttribution(request.speakers, segments);
    const firstName = attribution && first ? speakerNameOf(attribution, first.speakerId) : undefined;
    const lastName = attribution && last ? speakerNameOf(attribution, last.speakerId) : undefined;
    options.onUsage?.({ inputTokens: 0, outputTokens: 0 });
    const moments = withBookmarkMoments(first ? [{ text: `[live] ${first.text}`, kind: 'key', atMs: first.startMs, sourceSegmentIds: [first.id] }] : [], request.bookmarks, segments);
    return {
      sessionId: request.sessionId,
      kind: 'live',
      language: request.language,
      origin: 'generated',
      translatedFrom: null,
      title: 'Mock live notes',
      overview: `Mock live overview of ${segments.length} segment(s).`,
      keywords: ['mock', 'live notes'],
      keyPoints: tail.map((s) => ({ text: `[live] ${s.text}`, sourceSegmentIds: [s.id] })),
      decisions:
        first && firstName !== undefined && first.speakerId !== undefined
          ? [{ text: `[live] decision: ${first.text}`, sourceSegmentIds: [first.id], speakerIds: [first.speakerId] }]
          : [],
      actionItems:
        last && lastName !== undefined && last.speakerId !== undefined
          ? [
              {
                owner: lastName,
                task: `[live] follow up: ${last.text}`,
                due: null,
                sourceSegmentIds: [last.id],
                ownerSpeakerId: last.speakerId,
              },
            ]
          : [],
      openQuestions: [],
      ...(moments ? { moments } : {}),
      coveredSegmentCount: segments.length,
      generatedAt,
      model: this.model,
    };
  }
}
