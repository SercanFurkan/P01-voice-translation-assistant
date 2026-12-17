/**
 * Pure reducer for everything the live screen shows. Server messages are used directly as
 * actions; client-side events use `local/...` action types.
 *
 * Rules (docs/ARCHITECTURE.md §3 step 7, §6.1):
 *  - everything is keyed by segmentId, ordered by `index`
 *  - stale partial revisions are ignored; an empty partial removes the open partial
 *  - session.snapshot replaces the transcript state (client-only gaps/notices survive)
 *  - translation messages may arrive out of order across segments
 */
import type {
  ErrorCode,
  ErrorInfo,
  LanguageCode,
  LiveNotesHealth,
  MeetingNotes,
  NotesInfo,
  NotesResponse,
  NotesVariantState,
  SegmentId,
  ServerMessage,
  ServiceHealth,
  ServiceModes,
  SessionConfig,
  SessionId,
  SessionInfoResponse,
  SessionState,
  Speaker,
  SpeakersUpdateMessage,
  SttConnectionStatus,
  TranscriptDownloads,
  TranscriptPartial,
  TranscriptSegment,
} from '@p01/shared';
import type { ConnectionEvent, ConnectionState } from '../net/ws-client';
import {
  failedVariant,
  onlyReady,
  pendingVariant,
  toFinalNotes,
  withVariant,
  type FinalNotesByLanguage,
} from './notes';

export type Phase = 'idle' | 'starting' | 'live' | 'ending' | 'ended' | 'failed';

export interface Notice {
  /** Equals the error code; at most one notice per code. */
  code: ErrorCode;
  error: ErrorInfo;
  fatal: boolean;
}

export interface AudioGapMarker {
  id: string;
  /** Marker is shown after this segment (null = before the first one). */
  afterSegmentId: SegmentId | null;
  durationMs: number;
}

export interface TranslationDraft {
  segmentId: SegmentId;
  revision: number;
  language: LanguageCode;
  text: string;
}

export interface EndedInfo {
  endedAt: string | null;
  durationMs: number;
  segmentCount: number;
  reason: Extract<ServerMessage, { type: 'session.ended' }>['reason'] | null;
}

export interface SessionViewState {
  phase: Phase;
  sessionId: SessionId | null;
  config: SessionConfig | null;
  startedAt: string | null;
  services: ServiceModes | null;
  downloads: TranscriptDownloads | null;
  serverState: SessionState | null;
  stt: SttConnectionStatus | null;
  translationHealth: ServiceHealth | null;
  connection: ConnectionState;
  segments: TranscriptSegment[];
  partial: TranscriptPartial | null;
  /** Last partial revision seen for the open id (also after an empty partial). */
  lastPartial: { segmentId: SegmentId; revision: number } | null;
  draft: TranslationDraft | null;
  notices: Notice[];
  gaps: AudioGapMarker[];
  ended: EndedInfo | null;
  /** State of every final notes variant (null until the server told us). */
  notes: NotesInfo | null;
  /** Latest live draft (primary language); kept after the meeting as a fallback. */
  liveNotes: MeetingNotes | null;
  /** Ready final notes by language. */
  finalNotes: FinalNotesByLanguage;
  liveNotesHealth: LiveNotesHealth | null;
  lastPipelineMs: number | null;
  /** Every speaker of the session (merged ones included), exactly as the server sent them. v3 only. */
  speakers: Speaker[];
  /** A rename/merge happened after the final notes were generated (REST answer, ARCHITECTURE §17.5). */
  notesStale: boolean;
}

export const initialSessionState: SessionViewState = {
  phase: 'idle',
  sessionId: null,
  config: null,
  startedAt: null,
  services: null,
  downloads: null,
  serverState: null,
  stt: null,
  translationHealth: null,
  connection: 'idle',
  segments: [],
  partial: null,
  lastPartial: null,
  draft: null,
  notices: [],
  gaps: [],
  ended: null,
  notes: null,
  liveNotes: null,
  finalNotes: {},
  liveNotesHealth: null,
  lastPipelineMs: null,
  speakers: [],
  notesStale: false,
};

export type LocalAction =
  | { type: 'local/start' }
  | { type: 'local/reset' }
  | { type: 'local/ending' }
  | { type: 'local/connection'; event: ConnectionEvent }
  | { type: 'local/notice'; error: ErrorInfo; fatal?: boolean }
  | { type: 'local/dismiss'; code: ErrorCode }
  | { type: 'local/audio-gap'; durationMs: number }
  | { type: 'local/translation-retrying'; segmentId: SegmentId }
  /** A notes action was sent: mark the variants pending until the server confirms. */
  | { type: 'local/notes-requested'; scope: 'all' | 'language'; language: LanguageCode }
  /** REST answer of GET /notes (full state). */
  | { type: 'local/notes-polled'; response: NotesResponse }
  /** REST answer of POST /notes[/:lang] (state only). */
  | { type: 'local/notes-accepted'; notes: NotesInfo }
  /** A notes request failed before the server could take it, or polling gave up. */
  | { type: 'local/notes-failed'; language: LanguageCode; error: ErrorInfo }
  | { type: 'local/session-info'; info: SessionInfoResponse }
  /** REST answer of PATCH / merge: the new full list and whether the notes are now out of date. */
  | { type: 'local/speakers-changed'; sessionId: SessionId; speakers: Speaker[]; notesStale: boolean; keepList?: boolean }
  /** REST answer of GET /speakers (a session opened without a live connection). */
  | { type: 'local/speakers-loaded'; sessionId: SessionId; speakers: Speaker[] }
  /** Rows of a reopened past meeting (REST). Ignored for another session. */
  | { type: 'local/segments-loaded'; sessionId: SessionId; segments: TranscriptSegment[] };

export type SessionAction = ServerMessage | SpeakersUpdateMessage | LocalAction;

/* ------------------------------------------------------------------ */
/* helpers                                                             */
/* ------------------------------------------------------------------ */

const STT_TROUBLE: readonly ErrorCode[] = ['STT_UNAVAILABLE', 'STT_STREAM_DROPPED', 'STT_RATE_LIMITED'];
const TRANSLATION_TROUBLE: readonly ErrorCode[] = [
  'TRANSLATION_FAILED',
  'TRANSLATION_TIMEOUT',
  'TRANSLATION_RATE_LIMITED',
  'LLM_AUTH_FAILED',
];

function withoutCodes(notices: Notice[], codes: readonly ErrorCode[]): Notice[] {
  return notices.some((n) => codes.includes(n.code)) ? notices.filter((n) => !codes.includes(n.code)) : notices;
}

function addNotice(notices: Notice[], error: ErrorInfo, fatal: boolean): Notice[] {
  const notice: Notice = { code: error.code, error, fatal };
  const i = notices.findIndex((n) => n.code === error.code);
  if (i === -1) return [...notices, notice];
  const next = notices.slice();
  next[i] = notice;
  return next;
}

/** Index of a segment, searching from the end (updates nearly always target recent segments). */
function indexOfSegment(segments: TranscriptSegment[], id: SegmentId): number {
  for (let i = segments.length - 1; i >= 0; i--) if (segments[i]?.id === id) return i;
  return -1;
}

function updateSegment(
  state: SessionViewState,
  id: SegmentId,
  update: (s: TranscriptSegment) => TranscriptSegment | null,
): SessionViewState {
  const i = indexOfSegment(state.segments, id);
  const current = state.segments[i];
  if (i === -1 || !current) return state;
  const next = update(current);
  if (next === null || next === current) return state;
  const segments = state.segments.slice();
  segments[i] = next;
  return { ...state, segments };
}

function insertSegment(segments: TranscriptSegment[], segment: TranscriptSegment): TranscriptSegment[] {
  const last = segments[segments.length - 1];
  if (!last || segment.index > last.index) return [...segments, segment];
  const next = segments.slice();
  let at = next.length;
  while (at > 0 && (next[at - 1]?.index ?? 0) > segment.index) at--;
  next.splice(at, 0, segment);
  return next;
}

function phaseForServerState(state: SessionState): Phase {
  switch (state) {
    case 'ending':
      return 'ending';
    case 'ended':
      return 'ended';
    case 'failed':
      return 'failed';
    default:
      return 'live';
  }
}

/** Translation is "done enough" that a late partial/draft must not overwrite it. */
function isTranslationSettled(s: TranscriptSegment): boolean {
  return s.translation?.status === 'done';
}

/* ------------------------------------------------------------------ */
/* reducer                                                             */
/* ------------------------------------------------------------------ */

/** REST loads of a reopened meeting apply only to that session, and never while a meeting is starting or running. */
function isReopenedMeeting(state: SessionViewState, sessionId: SessionId): boolean {
  if (state.sessionId === null || state.sessionId !== sessionId) return false;
  return state.phase !== 'starting' && state.phase !== 'live' && state.phase !== 'ending';
}

export function sessionReducer(state: SessionViewState, action: SessionAction): SessionViewState {
  switch (action.type) {
    /* ------------ local ------------ */
    case 'local/start':
      return { ...initialSessionState, phase: 'starting', connection: 'connecting' };

    case 'local/reset':
      return initialSessionState;

    case 'local/ending':
      return state.phase === 'live' || state.phase === 'starting' ? { ...state, phase: 'ending' } : state;

    case 'local/connection': {
      const { state: connection } = action.event;
      let notices = state.notices;
      if (connection === 'connected') notices = withoutCodes(notices, ['CONNECTION_LOST']);
      return { ...state, connection, notices };
    }

    case 'local/notice': {
      const fatal = action.fatal ?? false;
      const notices = addNotice(state.notices, action.error, fatal);
      const waitingForEnd = state.phase === 'ending' && state.sessionId !== null && action.error.code === 'CONNECTION_LOST';
      const phase =
        fatal && !waitingForEnd && state.phase !== 'ended' && state.phase !== 'idle' ? ('failed' as const) : state.phase;
      return { ...state, notices, phase };
    }

    case 'local/dismiss':
      return { ...state, notices: state.notices.filter((n) => n.code !== action.code) };

    case 'local/audio-gap': {
      const last = state.segments[state.segments.length - 1];
      const marker: AudioGapMarker = {
        id: `gap-${state.gaps.length + 1}`,
        afterSegmentId: last?.id ?? null,
        durationMs: action.durationMs,
      };
      return { ...state, gaps: [...state.gaps, marker] };
    }

    case 'local/translation-retrying':
      return updateSegment(state, action.segmentId, (s) =>
        s.translation?.status === 'failed'
          ? { ...s, translation: { status: 'pending', language: s.translation.language, text: null } }
          : null,
      );

    case 'local/notes-requested': {
      const primary = state.notes?.variants[0]?.language ?? state.config?.notesLanguages[0] ?? action.language;
      if (action.scope === 'language') {
        const origin: NotesVariantState['origin'] = action.language === primary ? 'generated' : 'translated';
        const notes = withVariant(state.notes, pendingVariant(action.language, origin));
        return { ...state, notes, finalNotes: onlyReady(state.finalNotes, notes) };
      }
      // Regenerate: the primary and every other variant are rebuilt.
      const variants = (state.notes?.variants ?? [{ language: primary, origin: 'generated' as const }]).map((variant) =>
        pendingVariant(variant.language, variant.origin),
      );
      return { ...state, notes: { variants }, finalNotes: {}, notesStale: false };
    }

    case 'local/notes-polled': {
      const { notes, finalNotes, liveNotes } = action.response;
      return {
        ...state,
        notes,
        finalNotes: onlyReady(toFinalNotes(finalNotes), notes),
        liveNotes: liveNotes ?? state.liveNotes,
      };
    }

    case 'local/notes-accepted': {
      // The HTTP answer can arrive after newer WebSocket messages: never downgrade a variant that is already ready.
      const current = state.notes?.variants ?? [];
      const notes: NotesInfo = {
        ...(action.notes.speakerPass ? { speakerPass: action.notes.speakerPass } : {}),
        variants: action.notes.variants.map((incoming) => {
          const known = current.find((variant) => variant.language === incoming.language);
          return known?.status === 'ready' && incoming.status !== 'ready' ? known : incoming;
        }),
      };
      return { ...state, notes, finalNotes: onlyReady(state.finalNotes, notes) };
    }

    case 'local/notes-failed': {
      const origin = state.notes?.variants.find((variant) => variant.language === action.language)?.origin;
      const notes = withVariant(
        state.notes,
        failedVariant(action.language, origin ?? (state.notes?.variants[0] ? 'translated' : 'generated'), action.error),
      );
      return { ...state, notes, finalNotes: onlyReady(state.finalNotes, notes) };
    }

    case 'local/session-info': {
      const info = action.info;
      const finished = info.state === 'ended' || info.state === 'failed';
      // A session opened by URL (nothing in memory yet): adopt its identity, and mark the
      // connection closed so the REST fallback keeps polling notes that are still pending.
      const adopt =
        state.sessionId === null
          ? {
              sessionId: info.sessionId,
              config: info.config,
              startedAt: info.startedAt,
              connection: finished ? ('closed' as const) : state.connection,
            }
          : {};
      return {
        ...state,
        ...adopt,
        downloads: info.downloads,
        notes: info.notes,
        finalNotes: onlyReady(state.finalNotes, info.notes),
        serverState: info.state,
        phase: finished ? (info.state === 'failed' ? 'failed' : 'ended') : state.phase,
        partial: finished ? null : state.partial,
        draft: finished ? null : state.draft,
        notices: finished ? withoutCodes(state.notices, ['CONNECTION_LOST']) : state.notices,
        ended: finished
          ? {
              endedAt: info.endedAt,
              durationMs: info.durationMs,
              segmentCount: info.segmentCount,
              reason: state.ended?.reason ?? null,
            }
          : state.ended,
      };
    }

    // REST answers for a session that is no longer the one on screen are dropped.
    case 'local/speakers-changed':
      if (state.sessionId !== null && action.sessionId !== state.sessionId) return state;
      return { ...state, speakers: action.keepList ? state.speakers : action.speakers, notesStale: action.notesStale };

    case 'local/speakers-loaded':
      if (!isReopenedMeeting(state, action.sessionId)) return state;
      return { ...state, speakers: action.speakers };

    case 'local/segments-loaded':
      if (!isReopenedMeeting(state, action.sessionId)) return state;
      return { ...state, segments: [...action.segments].sort((a, b) => a.index - b.index) };

    /* ------------ server ------------ */
    case 'speakers.update':
      // Full replace. A message for another session (stale socket) is ignored.
      if (state.sessionId !== null && action.sessionId !== state.sessionId) return state;
      return { ...state, speakers: action.speakers };

    case 'session.started':
      return {
        ...initialSessionState,
        phase: state.phase === 'ending' ? 'ending' : 'live',
        connection: state.connection === 'idle' ? 'connected' : state.connection,
        sessionId: action.sessionId,
        config: action.config,
        startedAt: action.startedAt,
        services: action.services,
        downloads: action.downloads,
        serverState: 'active',
        notices: state.notices.filter((n) => !n.fatal),
        gaps: state.gaps,
      };

    case 'session.snapshot': {
      const nextPhase = phaseForServerState(action.state);
      return {
        ...state,
        phase: state.phase === 'ending' && nextPhase === 'live' ? 'ending' : nextPhase,
        sessionId: action.sessionId,
        config: action.config,
        startedAt: action.startedAt,
        services: action.services,
        downloads: action.downloads,
        serverState: action.state,
        segments: [...action.segments].sort((a, b) => a.index - b.index),
        partial: action.partial && action.partial.text !== '' ? action.partial : null,
        lastPartial: action.partial
          ? { segmentId: action.partial.segmentId, revision: action.partial.revision }
          : null,
        draft: null,
        notes: action.notes,
        liveNotes: action.liveNotes,
        finalNotes: toFinalNotes(action.finalNotes),
        speakers: action.speakers ?? [],
        notices: withoutCodes(state.notices, ['CONNECTION_LOST']),
      };
    }

    case 'status': {
      let notices = state.notices;
      if (action.stt === 'connected') notices = withoutCodes(notices, STT_TROUBLE);
      if (action.translation === 'ok') notices = withoutCodes(notices, TRANSLATION_TROUBLE);
      let phase = state.phase;
      if (action.state === 'ending' && (phase === 'live' || phase === 'starting')) phase = 'ending';
      else if (action.state === 'active' && phase === 'starting') phase = 'live';
      return {
        ...state,
        phase,
        serverState: action.state,
        stt: action.stt,
        translationHealth: action.translation,
        liveNotesHealth: action.liveNotes,
        services: action.services,
        notices,
      };
    }

    case 'transcript.partial': {
      const { type: _type, ...partial } = action;
      // Already final (late/stale message) or older than what is shown.
      if (indexOfSegment(state.segments, partial.segmentId) !== -1) return state;
      const seen = state.lastPartial;
      if (seen && seen.segmentId === partial.segmentId && partial.revision <= seen.revision) return state;
      const lastPartial = { segmentId: partial.segmentId, revision: partial.revision };
      if (partial.text === '') {
        return { ...state, partial: null, lastPartial, draft: null };
      }
      const draft = state.draft && state.draft.segmentId === partial.segmentId ? state.draft : null;
      return { ...state, partial, lastPartial, draft };
    }

    case 'transcript.final': {
      const incoming = action.segment;
      const clearsPartial = state.partial?.segmentId === incoming.id;
      const base: SessionViewState = {
        ...state,
        partial: clearsPartial ? null : state.partial,
        draft: state.draft?.segmentId === incoming.id ? null : state.draft,
      };
      const i = indexOfSegment(state.segments, incoming.id);
      const existing = state.segments[i];
      if (existing) {
        // Duplicate delivery: keep the more advanced translation state.
        const keep = existing.translation && existing.translation.status !== 'pending';
        const segments = state.segments.slice();
        segments[i] = keep ? { ...incoming, translation: existing.translation } : incoming;
        return { ...base, segments };
      }
      return { ...base, segments: insertSegment(state.segments, incoming) };
    }

    case 'translation.draft': {
      const partial = state.partial;
      if (!partial || partial.segmentId !== action.segmentId || action.revision < partial.revision) return state;
      return {
        ...state,
        draft: { segmentId: action.segmentId, revision: action.revision, language: action.language, text: action.text },
      };
    }

    case 'translation.partial':
      return updateSegment(state, action.segmentId, (s) =>
        isTranslationSettled(s)
          ? null
          : { ...s, translation: { status: 'streaming', language: action.language, text: action.text } },
      );

    case 'translation.final': {
      const next = updateSegment(state, action.segmentId, (s) => ({
        ...s,
        translation: { status: 'done', language: action.language, text: action.text },
      }));
      return { ...next, lastPipelineMs: action.pipelineMs };
    }

    case 'translation.failed':
      return updateSegment(state, action.segmentId, (s) => ({
        ...s,
        translation: {
          status: 'failed',
          language: s.translation?.language ?? state.config?.targetLanguage ?? 'en',
          text: null,
          error: action.error,
        },
      }));

    case 'error': {
      if (action.error.code === 'INVALID_MESSAGE') return state; // dev-only, logged by the caller
      // A resume rejection can arrive while the server is draining or after it persisted the session.
      if (
        action.fatal && state.phase === 'ending' && state.sessionId !== null &&
        (action.error.code === 'SESSION_ENDED' || action.error.code === 'SESSION_NOT_FOUND')
      ) return state;
      const phase =
        action.fatal && state.phase !== 'ended' && state.phase !== 'idle' ? ('failed' as const) : state.phase;
      return { ...state, notices: addNotice(state.notices, action.error, action.fatal), phase };
    }

    case 'session.ended':
      return {
        ...state,
        phase: 'ended',
        serverState: 'ended',
        partial: null,
        draft: null,
        downloads: action.downloads,
        notes: action.notes,
        finalNotes: onlyReady(state.finalNotes, action.notes),
        ended: {
          endedAt: action.endedAt,
          durationMs: action.durationMs,
          segmentCount: action.segmentCount,
          reason: action.reason,
        },
      };

    case 'notes.live':
      return { ...state, liveNotes: action.notes };

    case 'notes.ready':
      return { ...state, finalNotes: { ...state.finalNotes, [action.notes.language]: action.notes } };

    case 'notes.status':
      return { ...state, notes: action.notes, finalNotes: onlyReady(state.finalNotes, action.notes) };

    case 'pong':
      return state;
  }
}

/* ------------------------------------------------------------------ */
/* selectors / formatting                                              */
/* ------------------------------------------------------------------ */

/** True when the user can ask for another attempt (not for refusals). */
export function canRetryTranslation(segment: TranscriptSegment): boolean {
  const t = segment.translation;
  return t?.status === 'failed' && t.error?.retryable !== false && t.error?.code !== 'TRANSLATION_REFUSED';
}

/** mm:ss, or h:mm:ss from one hour on. Matches the transcript export closely enough for reading. */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}
