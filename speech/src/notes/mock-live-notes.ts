import type { LiveNotesRequest, LiveNotesUpdater, MeetingNotes, MockFaults, NotesCallOptions } from '@p01/shared';
import { SpeechError } from '../errors';
import { notesAbortedError } from './abortable';
import { MOCK_NOTES_MODEL } from './mock-notes-generator';

export interface MockLiveNotesUpdaterOptions {
  faults?: MockFaults;
}

/**
 * Deterministic offline live-notes updater (ARCHITECTURE §12.11). No wall clock:
 * `generatedAt = startedAt + last segment endMs`.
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
    options.onUsage?.({ inputTokens: 0, outputTokens: 0 });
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
      decisions: [],
      actionItems: [],
      openQuestions: [],
      coveredSegmentCount: segments.length,
      generatedAt,
      model: this.model,
    };
  }
}
