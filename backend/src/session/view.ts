import type {
  ConsentRecord,
  IsoDateString,
  MeetingNotes,
  NotesInfo,
  SessionConfig,
  SessionId,
  SessionState,
  Speaker,
  TranscriptSegment,
} from '@p01/shared';
import type { SpeakersFile } from '../speakers/registry';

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
  /**
   * Every speaker of the session, merged ones included, ordinal order (ARCHITECTURE §17.8). Empty for sessions
   * without speakers (v2 folders, diarization off). Use `speakerIndex()` / `activeSpeakers()` to read it.
   */
  speakers: Speaker[];
  /** Changes on every effective speaker change (rename, merge, new speaker): the cache key of rendered exports. */
  speakersRevision: number;
  /** The speakers revision the final notes were generated from (persisted in notes.json); absent when unknown. */
  notesSpeakersRevision?: number;
  /** Only set by `SessionStore.load`: the full registry state (bindings, base origins) a restored session resumes from. */
  speakerState?: SpeakersFile;
}
