import type {
  ActionItem,
  ErrorCode,
  ErrorInfo,
  IsoDateString,
  LanguageCode,
  MeetingNotes,
  NotesInfo,
  SegmentId,
  SessionConfig,
  SessionId,
} from '@p01/shared';

/**
 * Protocol v1 shapes, kept only to read old session folders (ARCHITECTURE §12.7).
 * The conversion is pure and in-memory: nothing here touches the disk.
 */

export type LegacySummaryStatus = 'not_started' | 'pending' | 'ready' | 'failed';

export interface LegacyConfig extends Omit<SessionConfig, 'notesLanguages' | 'liveNotes'> {
  summaryLanguage?: LanguageCode;
  notesLanguages?: LanguageCode[];
  liveNotes?: boolean;
}

export interface LegacySummary {
  sessionId: SessionId;
  language: LanguageCode;
  title: string;
  overview: string;
  keyPoints: string[];
  decisions: Array<{ text: string; sourceSegmentIds?: SegmentId[] }>;
  actionItems: ActionItem[];
  generatedAt: IsoDateString;
  model: string;
}

export interface LegacyRecordFields {
  config: LegacyConfig;
  summaryStatus: LegacySummaryStatus;
  summaryError: ErrorInfo | null;
}

export interface LegacyConversion {
  config: SessionConfig;
  notes: NotesInfo;
  finalNotes: MeetingNotes[];
}

const CODE_MAP: Partial<Record<string, ErrorCode>> = {
  SUMMARY_FAILED: 'NOTES_FAILED',
  SUMMARY_TIMEOUT: 'NOTES_TIMEOUT',
  SUMMARY_REFUSED: 'NOTES_REFUSED',
};

export function mapLegacyError(error: ErrorInfo): ErrorInfo {
  const code = CODE_MAP[error.code as string];
  return code ? { ...error, code } : error;
}

export const INTERRUPTED_NOTES_ERROR: ErrorInfo = {
  code: 'NOTES_FAILED',
  message: 'The server stopped before the notes were finished.',
  retryable: true,
};

const isStringArray = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');
const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Structural check of a parsed summary.json; a corrupt file must not crash the loader. */
export function isValidLegacySummary(v: unknown): v is LegacySummary {
  return (
    isObject(v) &&
    typeof v.language === 'string' &&
    typeof v.title === 'string' &&
    typeof v.overview === 'string' &&
    isStringArray(v.keyPoints) &&
    Array.isArray(v.decisions) &&
    v.decisions.every((d) => isObject(d) && typeof d.text === 'string') &&
    Array.isArray(v.actionItems) &&
    v.actionItems.every(isObject) &&
    typeof v.generatedAt === 'string' &&
    typeof v.model === 'string'
  );
}

/** v1 `MeetingSummary` -> one final, generated `MeetingNotes`. */
export function convertLegacySummary(summary: LegacySummary, segmentCount: number): MeetingNotes {
  return {
    sessionId: summary.sessionId,
    kind: 'final',
    language: summary.language,
    origin: 'generated',
    translatedFrom: null,
    title: summary.title,
    overview: summary.overview,
    keyPoints: summary.keyPoints.map((text) => ({ text, sourceSegmentIds: [] })),
    decisions: summary.decisions.map((d) => ({ text: d.text, sourceSegmentIds: d.sourceSegmentIds ?? [] })),
    actionItems: summary.actionItems.map((a) => ({ ...a })),
    openQuestions: [],
    coveredSegmentCount: segmentCount,
    generatedAt: summary.generatedAt,
    model: summary.model,
  };
}

/** v1 record + summary -> v2 config, notes state and final notes. */
export function convertLegacySession(
  record: LegacyRecordFields,
  summary: LegacySummary | null,
  segmentCount: number,
): LegacyConversion {
  const { summaryLanguage, notesLanguages: _n, liveNotes: _l, ...rest } = record.config;
  void _n;
  void _l;
  const language = summary?.language ?? summaryLanguage ?? record.config.targetLanguage;
  const config: SessionConfig = { ...rest, notesLanguages: [language], liveNotes: false };

  if (summary) {
    return {
      config,
      notes: { variants: [{ language, origin: 'generated', status: 'ready', error: null }] },
      finalNotes: [convertLegacySummary(summary, segmentCount)],
    };
  }
  let status: LegacySummaryStatus = record.summaryStatus;
  let error = record.summaryError ? mapLegacyError(record.summaryError) : null;
  if (status === 'pending' || status === 'ready') {
    // Pending = interrupted; "ready" without summary.json = the file is lost.
    status = 'failed';
    error = INTERRUPTED_NOTES_ERROR;
  }
  if (status === 'failed' && !error) error = { code: 'NOTES_FAILED', message: 'Summary generation failed.', retryable: true };
  return {
    config,
    notes: { variants: [{ language, origin: 'generated', status, error: status === 'failed' ? error : null }] },
    finalNotes: [],
  };
}
