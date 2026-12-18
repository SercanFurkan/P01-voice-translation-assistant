import type {
  ErrorInfo,
  MeetingNotes,
  NotesInfo,
  Speaker,
  SpeakerId,
  SessionConfig,
  SessionState,
  StatusMessage,
  TranscriptDownloads,
  TranscriptSegment,
} from '@p01/shared';
import type { CapturePhase, PanelEvent } from '../messages';

export interface PanelRow {
  id: string;
  index: number;
  text: string;
  /** null = still a partial. */
  final: boolean;
  revision: number;
  speakerId?: SpeakerId;
  translation: { text: string | null; status: 'pending' | 'streaming' | 'done' | 'failed' | 'skipped' } | null;
}

export interface PanelState {
  phase: CapturePhase;
  sessionId: string | null;
  sessionState: SessionState | null;
  config: SessionConfig | null;
  /** Ordered by segment index; partial last. */
  rows: PanelRow[];
  /** Full speaker list incl. merged ones (protocol v3); empty on a v2 server. */
  speakers: Speaker[];
  status: Pick<StatusMessage, 'stt' | 'translation' | 'liveNotes'> | null;
  liveNotes: MeetingNotes | null;
  finalNotes: MeetingNotes[];
  notes: NotesInfo | null;
  downloads: TranscriptDownloads | null;
  warnings: string[];
  error: ErrorInfo | { code: string; message: string } | null;
  /** Last translation pipeline latency (ms), for the status line. */
  lastPipelineMs: number | null;
}

export const initialPanelState: PanelState = {
  phase: 'idle',
  sessionId: null,
  sessionState: null,
  config: null,
  rows: [],
  speakers: [],
  status: null,
  liveNotes: null,
  finalNotes: [],
  notes: null,
  downloads: null,
  warnings: [],
  error: null,
  lastPipelineMs: null,
};

function fromSegment(s: TranscriptSegment): PanelRow {
  return {
    id: s.id,
    index: s.index,
    text: s.text,
    final: true,
    revision: Number.MAX_SAFE_INTEGER,
    ...(s.speakerId ? { speakerId: s.speakerId } : {}),
    translation: s.translation ? { text: s.translation.text, status: s.translation.status } : null,
  };
}

function upsert(rows: PanelRow[], row: PanelRow): PanelRow[] {
  const i = rows.findIndex((r) => r.id === row.id);
  const next = i >= 0 ? rows.map((r, j) => (j === i ? row : r)) : [...rows, row];
  return next.sort((a, b) => (a.final === b.final ? a.index - b.index : a.final ? -1 : 1));
}

function updateTranslation(rows: PanelRow[], id: string, t: PanelRow['translation']): PanelRow[] {
  return rows.map((r) => (r.id === id ? { ...r, translation: t } : r));
}

/**
 * True for a translation whose `language` is set and is not one the session translates into: the target
 * language (and, in bidirectional sessions, the source language too, since target-language speech is translated back).
 */
function foreignTranslation(state: PanelState, msg: { language?: string }): boolean {
  if (!msg.language || !state.config) return false;
  if (msg.language === state.config.targetLanguage) return false;
  return !(state.config.bidirectional && msg.language === state.config.sourceLanguage);
}

function upsertNotes(list: MeetingNotes[], n: MeetingNotes): MeetingNotes[] {
  return [...list.filter((x) => x.language !== n.language), n];
}

/** Side-panel state, same message semantics as the web app's session store (ARCHITECTURE §6.1, §12.5). */
export function reducePanel(state: PanelState, event: PanelEvent): PanelState {
  switch (event.kind) {
    case 'phase':
      // Never a silent "Hata": a failed state always carries some text.
      return event.phase === 'failed' && !state.error
        ? { ...state, phase: event.phase, error: { code: 'FAILED', message: 'Bağlantı kurulamadı. Tekrar deneyin.' } }
        : { ...state, phase: event.phase };
    case 'warning':
      return state.warnings.includes(event.text) ? state : { ...state, warnings: [...state.warnings, event.text] };
    case 'failure':
      return { ...state, error: { code: event.code, message: event.text } };
    case 'server':
      break;
  }
  const msg = event.msg;
  switch (msg.type) {
    case 'session.started':
      return {
        ...initialPanelState,
        phase: state.phase,
        warnings: state.warnings,
        sessionId: msg.sessionId,
        sessionState: 'active',
        config: msg.config,
        downloads: msg.downloads,
        notes: null,
      };
    case 'session.snapshot':
      return {
        ...state,
        sessionId: msg.sessionId,
        sessionState: msg.state,
        config: msg.config,
        speakers: msg.speakers ?? [],
        rows: [
          ...msg.segments.map(fromSegment),
          ...(msg.partial && msg.partial.text
            ? [{ id: msg.partial.segmentId, index: Number.MAX_SAFE_INTEGER, text: msg.partial.text, final: false, revision: msg.partial.revision, ...(msg.partial.speakerId ? { speakerId: msg.partial.speakerId } : {}), translation: null }]
            : []),
        ],
        notes: msg.notes,
        liveNotes: msg.liveNotes,
        finalNotes: msg.finalNotes,
        downloads: msg.downloads,
      };
    case 'transcript.partial': {
      const existing = state.rows.find((r) => r.id === msg.segmentId);
      if (existing && (existing.final || existing.revision >= msg.revision)) return state; // stale
      if (msg.text === '') return { ...state, rows: state.rows.filter((r) => r.id !== msg.segmentId) };
      return {
        ...state,
        rows: upsert(state.rows, { id: msg.segmentId, index: Number.MAX_SAFE_INTEGER, text: msg.text, final: false, revision: msg.revision, ...(msg.speakerId ? { speakerId: msg.speakerId } : {}), translation: null }),
      };
    }
    case 'transcript.final':
      return { ...state, rows: upsert(state.rows, fromSegment(msg.segment)) };
    case 'speakers.update':
      return { ...state, speakers: msg.speakers };
    case 'translation.partial':
      if (foreignTranslation(state, msg)) return state;
      return { ...state, rows: updateTranslation(state.rows, msg.segmentId, { text: msg.text, status: 'streaming' }) };
    case 'translation.final':
      if (foreignTranslation(state, msg)) return state;
      return { ...state, rows: updateTranslation(state.rows, msg.segmentId, { text: msg.text, status: 'done' }), lastPipelineMs: msg.pipelineMs };
    case 'translation.failed':
      if (foreignTranslation(state, msg)) return state;
      return { ...state, rows: updateTranslation(state.rows, msg.segmentId, { text: null, status: 'failed' }) };
    case 'translation.draft':
      return state; // greyed drafts are not shown in the MVP panel
    case 'status':
      return { ...state, sessionState: msg.state, status: { stt: msg.stt, translation: msg.translation, liveNotes: msg.liveNotes } };
    case 'error':
      return msg.fatal ? { ...state, error: msg.error } : state.warnings.includes(msg.error.message) ? state : { ...state, warnings: [...state.warnings, msg.error.message] };
    case 'session.ended':
      return { ...state, sessionState: 'ended', downloads: msg.downloads, notes: msg.notes, rows: state.rows.filter((r) => r.final) };
    case 'notes.live':
      return { ...state, liveNotes: msg.notes };
    case 'notes.ready':
      return { ...state, finalNotes: upsertNotes(state.finalNotes, msg.notes) };
    case 'notes.status':
      return { ...state, notes: msg.notes };
    default:
      return state; // pong and v3 messages the panel does not show
  }
}

/** True while notes are still being written after the end. */
export function notesPending(state: PanelState): boolean {
  return state.notes?.variants.some((v) => v.status === 'pending') ?? false;
}
