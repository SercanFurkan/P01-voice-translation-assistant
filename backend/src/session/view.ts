import type {
  ErrorInfo,
  IsoDateString,
  MeetingSummary,
  SessionConfig,
  SessionId,
  SessionState,
  SummaryStatus,
  TranscriptSegment,
} from '@p01/shared';

/** Read-only picture of a session, from memory or rebuilt from disk. Input of exporters and REST routes. */
export interface SessionView {
  sessionId: SessionId;
  state: SessionState;
  config: SessionConfig;
  startedAt: IsoDateString;
  endedAt: IsoDateString | null;
  endReason: string | null;
  durationMs: number;
  segments: TranscriptSegment[];
  summaryStatus: SummaryStatus;
  summary: MeetingSummary | null;
  summaryError: ErrorInfo | null;
}
