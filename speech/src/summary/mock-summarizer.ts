import type {
  MeetingSummary,
  MockFaults,
  SummarizeOptions,
  Summarizer,
  SummaryRequest,
} from '@p01/shared';
import { SpeechError } from '../errors';

export const MOCK_SUMMARIZER_MODEL = 'mock';

export interface MockSummarizerOptions {
  faults?: MockFaults;
}

/**
 * Deterministic offline summarizer. Builds a valid MeetingSummary from the first segments:
 * title "Mock summary", >= 1 decision, >= 1 action item. `generatedAt` = request.endedAt
 * so the output depends only on the request.
 * Zero segments -> TRANSCRIPT_EMPTY (checked before the injected `summaryError`).
 */
export class MockSummarizer implements Summarizer {
  readonly model = MOCK_SUMMARIZER_MODEL;
  private readonly faults: MockFaults;

  constructor(options: MockSummarizerOptions = {}) {
    this.faults = options.faults ?? {};
  }

  async summarize(request: SummaryRequest, options: SummarizeOptions = {}): Promise<MeetingSummary> {
    if (options.signal?.aborted) {
      throw new SpeechError('SUMMARY_FAILED', 'Summary aborted', { retryable: false });
    }
    const segments = request.segments;
    const first = segments[0];
    if (!first) {
      throw new SpeechError('TRANSCRIPT_EMPTY', 'Nothing was transcribed, so there is nothing to summarize', {
        retryable: false,
      });
    }
    if (this.faults.summaryError) {
      throw new SpeechError(this.faults.summaryError, `Mock summary failed (${this.faults.summaryError})`);
    }
    const last = segments[segments.length - 1] ?? first;
    const head = segments.slice(0, 3);
    return {
      sessionId: request.sessionId,
      language: request.language,
      title: 'Mock summary',
      overview: `Mock overview of ${segments.length} segment(s): ${head.map((s) => s.text).join(' ')}`,
      keyPoints: head.map((s) => s.text),
      decisions: [{ text: `Mock decision based on: ${first.text}`, sourceSegmentIds: [first.id] }],
      actionItems: [
        { owner: null, task: `Follow up on: ${last.text}`, due: null, sourceSegmentIds: [last.id] },
      ],
      generatedAt: request.endedAt,
      model: this.model,
    };
  }
}
