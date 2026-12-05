import { LANGUAGES, type LanguageCode, type MeetingNotes, type TranscriptSegment } from '@p01/shared';
import type { ExportInclude } from '@p01/shared';
import type { SessionView } from '../session/view';
import {
  TRANSLATION_PENDING,
  TRANSLATION_UNAVAILABLE,
  formatClock,
  formatDateTime,
  languagePair,
  singleLine,
  translationLine,
} from './format';
import { notesLabels, type NotesLabels } from './notes-labels';
import { ownerName, selectNotes, sourceTimeMs } from './notes-md';

/** Intermediate document consumed by the HTML, DOCX and Markdown-bundle renderers (ARCHITECTURE §13.4). Pure data. */

export type TextDir = 'ltr' | 'rtl';

/** Speaker names by segment id (`exportSpeakerDirectory` in speakers/resolve.ts); null for sessions without speakers. */
export interface SpeakerDirectory {
  /** Bumps when a speaker is renamed (cache key). */
  version: number;
  nameFor(segmentId: string): string | null;
  /** Current name of a speaker id (root resolved); undefined for an unknown id. Used for action-item owners. */
  speakerName(speakerId: string): string | undefined;
  isChannelRemote?(speakerId: string): boolean;
}

export interface ExportNoteItem {
  text: string;
  /** "00:01:23" of the earliest supporting segment, or null. */
  time: string | null;
}

export interface ExportActionItem {
  /** Resolved: the "not stated" label when the owner is null/blank. */
  owner: string;
  ownerStated: boolean;
  task: string;
  due: string;
  dueStated: boolean;
  time: string | null;
}

export interface ExportNotesBlock {
  language: LanguageCode;
  dir: TextDir;
  /** True when this block is the live draft (no final notes available). */
  draft: boolean;
  labels: NotesLabels;
  title: string;
  /** Meta line parts (notes word, date, duration, languages, translated-from, model, draft note). */
  metaParts: string[];
  overview: string;
  keyPoints: ExportNoteItem[];
  decisions: ExportNoteItem[];
  actionItems: ExportActionItem[];
  openQuestions: ExportNoteItem[];
}

export interface ExportTranslation {
  language: LanguageCode;
  dir: TextDir;
  text: string;
}

export interface ExportTranscriptEntry {
  segmentId: string;
  /** "00:01:23" */
  time: string;
  /** Language shown in the marker, e.g. "tr", "unknown" or "tr→en" for a translation used in a monolingual transcript. */
  marker: string;
  /** Language of `text` (null = unknown). */
  language: LanguageCode | null;
  dir: TextDir;
  speaker: string | null;
  text: string;
  /** Bilingual (lang=all) only: the segment's translation line, if any. */
  translation: ExportTranslation | null;
}

/** Labels of the transcript part of a document, in the document language (all renderers read these). */
export interface TranscriptLabels {
  transcriptHeading: string;
  noSpeech: string;
}

const TRANSCRIPT_LABELS: Partial<Record<LanguageCode, TranscriptLabels>> = {
  tr: { transcriptHeading: 'Transkript', noSpeech: 'Konuşma yazıya dökülmedi.' },
  en: { transcriptHeading: 'Transcript', noSpeech: 'No speech was transcribed.' },
};

/** Other languages fall back to English, like the notes labels. */
export const transcriptLabels = (language: LanguageCode): TranscriptLabels => TRANSCRIPT_LABELS[language] ?? TRANSCRIPT_LABELS.en!;

export interface ExportDocument {
  sessionId: string;
  title: string;
  /** Language of the document itself (HTML lang attribute). */
  language: LanguageCode;
  dir: TextDir;
  /** Heading and empty-state text of the transcript in the document language (HTML and DOCX). */
  labels: TranscriptLabels;
  lang: LanguageCode | 'all';
  /** Date, duration and language pair of the meeting. */
  metaParts: string[];
  notes: ExportNotesBlock[];
  /** Null when the transcript is not included. */
  transcript: ExportTranscriptEntry[] | null;
  /** Unique display names, first appearance order. Empty without a speaker directory. */
  speakers: string[];
}

export interface BuildExportOptions {
  lang: LanguageCode | 'all';
  include: readonly ExportInclude[];
  speakers?: SpeakerDirectory | null;
  timeZone?: string;
}

export const dirOf = (language: LanguageCode | null): TextDir => (language === 'ar' ? 'rtl' : 'ltr');

const nativeName = (code: LanguageCode): string => LANGUAGES.find((l) => l.code === code)?.nativeName ?? code;

function noteItems(items: readonly { text: string; sourceSegmentIds: string[] }[], segments: readonly TranscriptSegment[]): ExportNoteItem[] {
  return items.map((i) => {
    const t = sourceTimeMs(i.sourceSegmentIds, segments);
    return { text: singleLine(i.text), time: t === null ? null : formatClock(t) };
  });
}

function buildNotesBlock(view: SessionView, notes: MeetingNotes, draft: boolean, timeZone?: string, speakers: SpeakerDirectory | null = null): ExportNotesBlock {
  const l = notesLabels(notes.language);
  const metaParts = [l.notesWord, formatDateTime(view.startedAt, timeZone), `${l.duration} ${formatClock(view.durationMs)}`, languagePair(view.config)];
  if (notes.origin === 'translated' && notes.translatedFrom) metaParts.push(l.translatedFrom(nativeName(notes.translatedFrom)));
  metaParts.push(notes.model);
  if (draft) metaParts.push(l.draftNote);
  const stated = (s: string | null): boolean => s !== null && s.trim() !== '';
  return {
    language: notes.language,
    dir: dirOf(notes.language),
    draft,
    labels: l,
    title: singleLine(notes.title),
    metaParts,
    overview: notes.overview.trim(),
    keyPoints: noteItems(notes.keyPoints, view.segments),
    decisions: noteItems(notes.decisions, view.segments),
    actionItems: notes.actionItems.map((a) => {
      const t = sourceTimeMs(a.sourceSegmentIds, view.segments);
      // Same rule as the Markdown notes: the speaker's CURRENT name, else the generation-time owner text.
      const resolved = ownerName(a, { name: (id) => speakers?.speakerName(id), isChannelRemote: (id) => speakers?.isChannelRemote?.(id) ?? false });
      return {
        owner: resolved ? singleLine(resolved.name) : l.notStated,
        ownerStated: resolved !== null,
        task: singleLine(a.task),
        due: stated(a.due) ? singleLine(a.due!) : l.notStated,
        dueStated: stated(a.due),
        time: t === null ? null : formatClock(t),
      };
    }),
    openQuestions: noteItems(notes.openQuestions, view.segments),
  };
}

function bilingualEntry(s: TranscriptSegment, speaker: string | null): ExportTranscriptEntry {
  const t = translationLine(s);
  return {
    segmentId: s.id,
    time: formatClock(s.startMs),
    marker: s.language ?? 'unknown',
    language: s.language,
    dir: dirOf(s.language),
    speaker,
    text: singleLine(s.text),
    translation: t ? { language: t.language, dir: dirOf(t.language), text: t.text } : null,
  };
}

/** Monolingual rule (ARCHITECTURE §13.3): every segment exactly once, in language `lang` where possible. */
function monolingualEntry(s: TranscriptSegment, lang: LanguageCode, speaker: string | null): ExportTranscriptEntry {
  const base = { segmentId: s.id, time: formatClock(s.startMs), speaker, translation: null };
  const original = { ...base, marker: s.language ?? 'unknown', language: s.language, dir: dirOf(s.language), text: singleLine(s.text) };
  if (s.language === lang) return original;
  // The primary translation, or (v3) the translation into an extra target language (§22.1).
  const tr = s.translation?.language === lang ? s.translation : s.extraTranslations?.find((t) => t.language === lang);
  if (!tr || tr.language !== lang || tr.status === 'skipped') return original;
  if (tr.status === 'done' && tr.text !== null) {
    return { ...base, marker: `${s.language ?? 'unknown'}→${lang}`, language: lang, dir: dirOf(lang), text: singleLine(tr.text) };
  }
  const text = tr.status === 'failed' ? TRANSLATION_UNAVAILABLE : TRANSLATION_PENDING;
  return { ...base, marker: lang, language: lang, dir: dirOf(lang), text };
}

export function buildExportDocument(view: SessionView, options: BuildExportOptions): ExportDocument {
  const { lang, include, speakers = null, timeZone } = options;
  const selection = include.includes('notes') ? selectNotes(view, lang) : null;
  const notes = selection ? selection.notes.map((n) => buildNotesBlock(view, n, selection.draft, timeZone, speakers)) : [];

  let transcript: ExportTranscriptEntry[] | null = null;
  if (include.includes('transcript')) {
    transcript = view.segments.map((s) => {
      const name = speakers?.nameFor(s.id) ?? null;
      return lang === 'all' ? bilingualEntry(s, name) : monolingualEntry(s, lang, name);
    });
  }

  const names: string[] = [];
  for (const e of transcript ?? []) if (e.speaker && !names.includes(e.speaker)) names.push(e.speaker);

  const language = notes[0]?.language ?? (lang === 'all' ? view.config.sourceLanguage : lang);
  const date = formatDateTime(view.startedAt, timeZone);
  return {
    sessionId: view.sessionId,
    title: notes[0]?.title ?? `Meeting transcript — ${date}`,
    language,
    dir: dirOf(language),
    labels: transcriptLabels(language),
    lang,
    metaParts: [date, formatClock(view.durationMs), languagePair(view.config)],
    notes,
    transcript,
    speakers: names,
  };
}
