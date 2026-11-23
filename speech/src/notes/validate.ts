import type { ActionItem, LanguageCode, NoteItem, NotesKind, TranscriptSegment } from '@p01/shared';

export interface NotesBody {
  title: string;
  overview: string;
  keyPoints: NoteItem[];
  decisions: NoteItem[];
  actionItems: ActionItem[];
  openQuestions: NoteItem[];
}

export interface NotesCaps {
  keyPoints: number;
  decisions: number;
  actionItems: number;
  openQuestions: number;
}

/** Item caps per notes kind (ARCHITECTURE §12.9). */
export const NOTES_CAPS: Readonly<Record<NotesKind, NotesCaps>> = {
  final: { keyPoints: 12, decisions: 20, actionItems: 30, openQuestions: 12 },
  live: { keyPoints: 8, decisions: 10, actionItems: 15, openQuestions: 8 },
};

export function fallbackTitle(language: LanguageCode): string {
  return language === 'tr' ? 'Toplantı notları' : 'Meeting notes';
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function nonEmpty(v: unknown): string | null {
  return typeof v === 'string' && v.trim().length > 0 ? v.trim() : null;
}

/** Map model line numbers to segment ids: unknown dropped, deduplicated, ascending by index. */
function mapSources(src: unknown, idByIndex: ReadonlyMap<number, string>): string[] {
  if (!Array.isArray(src)) return [];
  const indices = new Set<number>();
  for (const x of src) {
    if (typeof x === 'number' && Number.isInteger(x) && idByIndex.has(x)) indices.add(x);
  }
  return [...indices].sort((a, b) => a - b).map((i) => idByIndex.get(i) as string);
}

function noteItems(value: unknown, idByIndex: ReadonlyMap<number, string>, cap: number): NoteItem[] {
  if (!Array.isArray(value)) return [];
  const out: NoteItem[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const text = nonEmpty(raw.text);
    if (text === null) continue;
    out.push({ text, sourceSegmentIds: mapSources(raw.src, idByIndex) });
    if (out.length >= cap) break;
  }
  return out;
}

function actionItems(value: unknown, idByIndex: ReadonlyMap<number, string>, cap: number): ActionItem[] {
  if (!Array.isArray(value)) return [];
  const out: ActionItem[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const task = nonEmpty(raw.task);
    if (task === null) continue;
    out.push({
      owner: nonEmpty(raw.owner),
      task,
      due: nonEmpty(raw.due),
      sourceSegmentIds: mapSources(raw.src, idByIndex),
    });
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Validate the model output and repair what can be repaired instead of failing: invalid items are dropped,
 * `src` line numbers are mapped to segment ids (via `segment.index`), lists are truncated to the caps of `kind`,
 * a missing title falls back to a localized default.
 * Returns null only if the value is not an object or has neither title nor overview (caller -> NOTES_FAILED).
 */
export function validateNotesBody(
  value: unknown,
  segments: readonly TranscriptSegment[],
  kind: NotesKind,
  language: LanguageCode,
): NotesBody | null {
  if (!isRecord(value)) return null;
  const title = nonEmpty(value.title);
  const overview = nonEmpty(value.overview);
  if (title === null && overview === null) return null;

  const idByIndex = new Map<number, string>();
  for (const s of segments) idByIndex.set(s.index, s.id);
  const caps = NOTES_CAPS[kind];

  return {
    title: title ?? fallbackTitle(language),
    overview: overview ?? '',
    keyPoints: noteItems(value.keyPoints, idByIndex, caps.keyPoints),
    decisions: noteItems(value.decisions, idByIndex, caps.decisions),
    actionItems: actionItems(value.actionItems, idByIndex, caps.actionItems),
    openQuestions: noteItems(value.openQuestions, idByIndex, caps.openQuestions),
  };
}
