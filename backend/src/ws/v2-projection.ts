import {
  V2_SERVER_MESSAGE_TYPES,
  type ActionItem,
  type ErrorInfo,
  type MeetingNotes,
  type NoteItem,
  type NotesInfo,
  type NotesVariantState,
  type ServerMessage,
  type ServerMessageV3,
  type ServiceModes,
  type SegmentTranslation,
  type SessionConfig,
  type TranscriptDownloads,
  type TranscriptPartial,
  type TranscriptSegment,
} from '@p01/shared';

/*
 * Server-side v2 projection (ARCHITECTURE §17.1). A v2 connection must never see a v3 field, now or after later
 * issues add more optional fields to v2 message types. Every v2 type is therefore REBUILT from an explicit
 * whitelist of its v2 keys (object literals typed as the v2 types); no "delete the known v3 keys" logic.
 * Optional keys are copied only when present, so a plain v2 message passes through deep-equal.
 */

const V2_TYPES: ReadonlySet<string> = new Set(V2_SERVER_MESSAGE_TYPES);

function errorInfo(e: ErrorInfo): ErrorInfo {
  return {
    code: e.code,
    message: e.message,
    retryable: e.retryable,
    ...(e.retryAfterMs !== undefined ? { retryAfterMs: e.retryAfterMs } : {}),
  };
}

/**
 * Is `language` a notes language only because of an extra target language (§22.1)? v2 never hears of extra languages, so
 * such notes variants are hidden. Notes language #0 (the primary variant, `variants[0]`) is always kept.
 */
function hiddenNotes(language: string, context: V2Context): boolean {
  return (context.extraLanguages ?? []).includes(language) && language !== context.primaryNotesLanguage;
}

function config(c: SessionConfig, context: V2Context): SessionConfig {
  return {
    sourceLanguage: c.sourceLanguage,
    targetLanguage: c.targetLanguage,
    bidirectional: c.bidirectional,
    notesLanguages: c.notesLanguages.filter((l) => !hiddenNotes(l, context)),
    audioSources: [...c.audioSources],
    translatePartials: c.translatePartials,
    liveNotes: c.liveNotes,
  };
}

function translation(t: SegmentTranslation | null): SegmentTranslation | null {
  if (t === null) return null;
  return {
    status: t.status,
    language: t.language,
    text: t.text,
    ...(t.error !== undefined ? { error: errorInfo(t.error) } : {}),
  };
}

function segment(s: TranscriptSegment): TranscriptSegment {
  return {
    id: s.id,
    index: s.index,
    text: s.text,
    language: s.language,
    startMs: s.startMs,
    endMs: s.endMs,
    source: s.source,
    translation: translation(s.translation),
    finalizedAt: s.finalizedAt,
  };
}

function partial(p: TranscriptPartial): TranscriptPartial {
  return { segmentId: p.segmentId, revision: p.revision, text: p.text, language: p.language, startMs: p.startMs };
}

function noteItem(n: NoteItem): NoteItem {
  return { text: n.text, sourceSegmentIds: [...n.sourceSegmentIds] };
}

function actionItem(a: ActionItem): ActionItem {
  return { owner: a.owner, task: a.task, due: a.due, sourceSegmentIds: [...a.sourceSegmentIds] };
}

function notes(n: MeetingNotes): MeetingNotes {
  return {
    sessionId: n.sessionId,
    kind: n.kind,
    language: n.language,
    origin: n.origin,
    translatedFrom: n.translatedFrom,
    title: n.title,
    overview: n.overview,
    keyPoints: n.keyPoints.map(noteItem),
    decisions: n.decisions.map(noteItem),
    actionItems: n.actionItems.map(actionItem),
    openQuestions: n.openQuestions.map(noteItem),
    ...(n.keywords !== undefined ? { keywords: [...n.keywords] } : {}),
    coveredSegmentCount: n.coveredSegmentCount,
    generatedAt: n.generatedAt,
    model: n.model,
  };
}

function variant(v: NotesVariantState): NotesVariantState {
  return { language: v.language, origin: v.origin, status: v.status, error: v.error === null ? null : errorInfo(v.error) };
}

function notesInfo(n: NotesInfo, context: V2Context): NotesInfo {
  return { variants: n.variants.filter((v) => !hiddenNotes(v.language, context)).map(variant) };
}

function services(s: ServiceModes): ServiceModes {
  return {
    stt: { provider: s.stt.provider, mode: s.stt.mode },
    translator: { model: s.translator.model, mode: s.translator.mode },
    notes: { model: s.notes.model, mode: s.notes.mode },
    liveNotes: { model: s.liveNotes.model, mode: s.liveNotes.mode, enabled: s.liveNotes.enabled },
  };
}

function downloads(d: TranscriptDownloads): TranscriptDownloads {
  return { markdown: d.markdown, text: d.text, notes: d.notes };
}

/** What the projection needs to know about the session behind the connection. */
export interface V2Context {
  /** `config.extraTargetLanguages` of the session (§22.1): messages about them are not part of the v2 stream. */
  extraLanguages?: readonly string[];
  /** `config.notesLanguages[0]` of the session: stays visible even if it is also an extra language. */
  primaryNotesLanguage?: string;
}

/**
 * The v2 form of an outgoing message, or null when v2 clients must not receive it (every type that is not in
 * `V2_SERVER_MESSAGE_TYPES`, e.g. `speakers.update`, and translation messages about extra target languages, §22.1).
 */
export function toV2(message: ServerMessageV3, context: V2Context = {}): ServerMessage | null {
  if (!V2_TYPES.has(message.type)) return null;
  const m = message as ServerMessage;
  const extras = context.extraLanguages ?? [];
  if ((m.type === 'translation.partial' || m.type === 'translation.final') && extras.includes(m.language)) return null;
  // The primary translation.failed never carries `language`; only extra languages do.
  if (m.type === 'translation.failed' && m.language !== undefined) return null;
  // Notes in a language that only an extra target language asked for are not part of the v2 stream.
  if ((m.type === 'notes.ready' || m.type === 'notes.live') && hiddenNotes(m.notes.language, context)) return null;
  switch (m.type) {
    case 'session.started':
      return {
        type: 'session.started',
        sessionId: m.sessionId,
        resumeToken: m.resumeToken,
        config: config(m.config, context),
        startedAt: m.startedAt,
        services: services(m.services),
        downloads: downloads(m.downloads),
      };
    case 'session.snapshot':
      return {
        type: 'session.snapshot',
        sessionId: m.sessionId,
        state: m.state,
        config: config(m.config, context),
        startedAt: m.startedAt,
        segments: m.segments.map(segment),
        partial: m.partial === null ? null : partial(m.partial),
        notes: notesInfo(m.notes, context),
        liveNotes: m.liveNotes === null || hiddenNotes(m.liveNotes.language, context) ? null : notes(m.liveNotes),
        finalNotes: m.finalNotes.filter((n) => !hiddenNotes(n.language, context)).map(notes),
        services: services(m.services),
        downloads: downloads(m.downloads),
      };
    case 'transcript.partial':
      return { type: 'transcript.partial', ...partial(m) };
    case 'transcript.final':
      return { type: 'transcript.final', segment: segment(m.segment) };
    case 'translation.draft':
      return { type: 'translation.draft', segmentId: m.segmentId, revision: m.revision, language: m.language, text: m.text };
    case 'translation.partial':
      return { type: 'translation.partial', segmentId: m.segmentId, language: m.language, text: m.text };
    case 'translation.final':
      return {
        type: 'translation.final',
        segmentId: m.segmentId,
        language: m.language,
        text: m.text,
        translationMs: m.translationMs,
        pipelineMs: m.pipelineMs,
      };
    case 'translation.failed':
      return { type: 'translation.failed', segmentId: m.segmentId, error: errorInfo(m.error) };
    case 'status':
      return {
        type: 'status',
        sessionId: m.sessionId,
        state: m.state,
        stt: m.stt,
        translation: m.translation,
        liveNotes: m.liveNotes,
        services: services(m.services),
      };
    case 'error':
      return {
        type: 'error',
        error: errorInfo(m.error),
        fatal: m.fatal,
        ...(m.segmentId !== undefined ? { segmentId: m.segmentId } : {}),
      };
    case 'session.ended':
      return {
        type: 'session.ended',
        sessionId: m.sessionId,
        endedAt: m.endedAt,
        durationMs: m.durationMs,
        segmentCount: m.segmentCount,
        reason: m.reason,
        downloads: downloads(m.downloads),
        notes: notesInfo(m.notes, context),
      };
    case 'notes.live':
      return { type: 'notes.live', sessionId: m.sessionId, notes: notes(m.notes) };
    case 'notes.ready':
      return { type: 'notes.ready', sessionId: m.sessionId, notes: notes(m.notes) };
    case 'notes.status':
      return { type: 'notes.status', sessionId: m.sessionId, notes: notesInfo(m.notes, context) };
    case 'pong':
      return { type: 'pong', t: m.t, serverTime: m.serverTime };
    default: {
      // Compile-time guard: a new v2 type must get a case above.
      const _exhaustive: never = m;
      void _exhaustive;
      return null;
    }
  }
}
