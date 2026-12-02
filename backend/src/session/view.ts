import type {
  ConsentRecord,
  IsoDateString,
  MeetingNotes,
  NotesInfo,
  SessionConfig,
  SessionId,
  SessionState,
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
  /** State of the final notes per language (same order as config.notesLanguages). */
  notes: NotesInfo;
  /** Latest live draft (kept after the meeting as a fallback). */
  liveNotes: MeetingNotes | null;
  /** Ready final variants, `notes.variants` order. */
  finalNotes: MeetingNotes[];
  /** User who started the session (ARCHITECTURE §14.4). Absent/null: anonymous local mode or a legacy session. */
  ownerId?: string | null;
  /** Recording consent (§16). */
  consent?: ConsentRecord | null;
}
