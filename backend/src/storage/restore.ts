import type { ConsentRecord, MeetingNotes, NotesInfo, SegmentTranslation, SessionConfig, SessionId, SessionState, TranscriptSegment } from '@p01/shared';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import { SpeakerRegistry } from '../speakers/registry';
import { INTERRUPTED_NOTES_ERROR } from './legacy';

/**
 * Rules shared by every store when a session is rebuilt (ARCHITECTURE 20.5). Pure: the file store and the
 * database store feed their raw data in and get the same normalised view out.
 */

/** Order segments by index and turn translations that never finished into `failed`. Mutates and returns `segments`. */
export function normalizeSegments(segments: TranscriptSegment[]): TranscriptSegment[] {
  segments.sort((a, b) => a.index - b.index);
  const interrupted = (language: SegmentTranslation['language']): SegmentTranslation => ({
    status: 'failed',
    language,
    text: null,
    error: { code: 'TRANSLATION_FAILED', message: 'Translation was interrupted.', retryable: false },
  });
  for (const s of segments) {
    const st = s.translation?.status;
    if (s.translation && (st === 'pending' || st === 'streaming')) s.translation = interrupted(s.translation.language);
    // Extra target languages (§22.1) follow the same rule.
    s.extraTranslations = s.extraTranslations?.map((t) => (t.status === 'pending' || t.status === 'streaming' ? interrupted(t.language) : t));
    if (s.extraTranslations === undefined) delete s.extraTranslations;
  }
  return segments;
}

/** Pending variants, and ready variants whose notes are lost, become failed (retryable). Returns notes info + ready finals. */
export function normalizeNotes(info: NotesInfo, stored: readonly MeetingNotes[]): { notes: NotesInfo; finalNotes: MeetingNotes[] } {
  const notes: NotesInfo = {
    variants: info.variants.map((v) => {
      if (v.status === 'pending') return { ...v, status: 'failed' as const, error: INTERRUPTED_NOTES_ERROR };
      if (v.status === 'ready' && !stored.some((n) => n.language === v.language)) {
        return { ...v, status: 'failed' as const, error: INTERRUPTED_NOTES_ERROR };
      }
      return v;
    }),
  };
  const finalNotes = notes.variants.filter((v) => v.status === 'ready').map((v) => stored.find((n) => n.language === v.language)!);
  return { notes, finalNotes };
}

/** A session that was still running when the process died is reported as failed (interrupted). */
export function isInterruptedState(state: SessionState): boolean {
  return state === 'active' || state === 'detached' || state === 'ending';
}

export function restoreDuration(
  meta: { startedAt: string; endedAt: string | null; durationMs: number },
  segments: readonly TranscriptSegment[],
): number {
  const lastEnd = segments.length ? segments[segments.length - 1]!.endMs : 0;
  return meta.endedAt !== null ? Math.max(0, Date.parse(meta.endedAt) - Date.parse(meta.startedAt)) : Math.max(meta.durationMs, lastEnd);
}

export interface RestoreInput {
  sessionId: SessionId;
  state: SessionState;
  config: SessionConfig;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  /** Value of the record (recomputed here like it always was). */
  durationMs: number;
  /** Already normalised (see {@link normalizeSegments}). */
  segments: TranscriptSegment[];
  notes: NotesInfo;
  liveNotes: MeetingNotes | null;
  finalNotes: MeetingNotes[];
  ownerId?: unknown;
  consent?: unknown;
  notesSpeakersRevision?: number;
  /** Raw speakers file content (possibly damaged) or null/undefined when there is none. */
  speakersFile: unknown;
  log: Logger;
}

export function buildRestoredView(input: RestoreInput): SessionView {
  const referenced = input.segments.flatMap((s) => (s.speakerId !== undefined ? [s.speakerId] : []));
  const registry = SpeakerRegistry.fromFile(input.speakersFile, referenced, { log: input.log });
  return {
    sessionId: input.sessionId,
    state: isInterruptedState(input.state) ? 'failed' : input.state,
    config: input.config,
    startedAt: input.startedAt,
    endedAt: input.endedAt,
    endReason: input.endReason ?? null,
    durationMs: restoreDuration(input, input.segments),
    segments: input.segments,
    notes: input.notes,
    liveNotes: input.liveNotes,
    finalNotes: input.finalNotes,
    ...(typeof input.ownerId === 'string' ? { ownerId: input.ownerId } : {}),
    ...(typeof input.consent === 'object' && input.consent !== null ? { consent: input.consent as ConsentRecord } : {}),
    speakers: registry.list(),
    speakersRevision: registry.revision,
    ...(input.notesSpeakersRevision !== undefined ? { notesSpeakersRevision: input.notesSpeakersRevision } : {}),
    speakerState: registry.toFile(),
  };
}
