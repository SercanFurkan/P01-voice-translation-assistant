import { MAX_MOMENTS, MOMENT_MERGE_WINDOW_MS } from '@p01/shared';
import type { ActionItem, Bookmark, LanguageCode, MomentKind, NoteItem, NoteMoment, NotesKind, TranscriptSegment } from '@p01/shared';
import { matchBookmarkMoments, sortMoments } from './bookmarks';
import { idsOfRefs } from './speakers';
import type { Attribution } from './speakers';

export interface NotesBody {
  title: string;
  overview: string;
  keyPoints: NoteItem[];
  decisions: NoteItem[];
  actionItems: ActionItem[];
  openQuestions: NoteItem[];
  /** Present only when the model gave at least one usable keyword. */
  keywords?: string[];
  /** Present only when at least one valid moment is left (§22.3). */
  moments?: NoteMoment[];
}

export const MAX_KEYWORDS = 8;
export const MAX_KEYWORD_CHARS = 40;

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

/** Trim, drop empty/non-string, de-duplicate case-insensitively, cap count and length. Undefined if none. */
export function cleanKeywords(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of value) {
    const text = nonEmpty(raw);
    if (text === null) continue;
    const kw = text.length > MAX_KEYWORD_CHARS ? text.slice(0, MAX_KEYWORD_CHARS).trim() : text;
    const key = kw.toLowerCase();
    if (kw.length === 0 || seen.has(key)) continue;
    seen.add(key);
    out.push(kw);
    if (out.length >= MAX_KEYWORDS) break;
  }
  return out.length > 0 ? out : undefined;
}

const MODEL_MOMENT_KINDS: ReadonlySet<string> = new Set<MomentKind>(['decision', 'action', 'question', 'key']);

/**
 * Moments (ARCHITECTURE §22.3, §22.4): an item needs a text and at least one known source line, because the time comes
 * from the first source segment (`startMs`), never from the model. Unknown kinds become `key`. The kind `bookmark` is
 * only taken from the model when the request had bookmarks (final notes); those moments are matched to the user's
 * bookmarks (see matchBookmarkMoments) and every bookmark ends up with exactly one moment, never capped or merged.
 * The other moments are capped to the first `cap` in model order (most important first), sorted by time (stable), and
 * two of the same kind within MOMENT_MERGE_WINDOW_MS become one: the earlier text and time are kept, the sources united.
 */
export function cleanMoments(
  value: unknown,
  segmentByIndex: ReadonlyMap<number, TranscriptSegment>,
  cap: number,
  bookmarks: readonly Bookmark[] = [],
  modelMayBookmark = false,
): NoteMoment[] {
  const parsed: NoteMoment[] = [];
  if (Array.isArray(value)) {
    for (const raw of value) {
      if (!isRecord(raw)) continue;
      const text = nonEmpty(raw.text);
      if (text === null || !Array.isArray(raw.src)) continue;
      const indices = [...new Set(raw.src.filter((x): x is number => typeof x === 'number' && Number.isInteger(x) && segmentByIndex.has(x)))].sort((a, b) => a - b);
      const first = indices[0] === undefined ? undefined : segmentByIndex.get(indices[0]);
      if (first === undefined) continue;
      const kind: MomentKind =
        raw.kind === 'bookmark' && modelMayBookmark
          ? 'bookmark'
          : typeof raw.kind === 'string' && MODEL_MOMENT_KINDS.has(raw.kind)
            ? (raw.kind as MomentKind)
            : 'key';
      parsed.push({ text, kind, atMs: first.startMs, sourceSegmentIds: indices.map((i) => (segmentByIndex.get(i) as TranscriptSegment).id) });
    }
  }
  const match = matchBookmarkMoments(
    parsed.filter((m) => m.kind === 'bookmark'),
    bookmarks,
    [...segmentByIndex.values()],
  );
  const valid: NoteMoment[] = [];
  for (const m of parsed) {
    if (m.kind === 'bookmark') {
      const demoted = match.demoted.get(m);
      if (demoted) valid.push(demoted);
    } else valid.push(m);
    if (valid.length >= cap) break;
  }
  const sorted = valid
    .map((m, i) => ({ m, i }))
    .sort((a, b) => a.m.atMs - b.m.atMs || a.i - b.i)
    .map((x) => x.m);
  const indexOfId = new Map<string, number>();
  for (const [index, segment] of segmentByIndex) indexOfId.set(segment.id, index);
  const merged: NoteMoment[] = [];
  const lastOfKind = new Map<MomentKind, NoteMoment>();
  for (const m of sorted) {
    const prev = lastOfKind.get(m.kind);
    if (prev && m.atMs - prev.atMs <= MOMENT_MERGE_WINDOW_MS) {
      // United sources stay in transcript order, whatever order the two moments listed them in.
      prev.sourceSegmentIds = [...new Set([...prev.sourceSegmentIds, ...m.sourceSegmentIds])].sort((a, b) => (indexOfId.get(a) ?? 0) - (indexOfId.get(b) ?? 0));
      continue;
    }
    merged.push(m);
    lastOfKind.set(m.kind, m);
  }
  return sortMoments(merged, match.bookmarkMoments);
}

function noteItems(
  value: unknown,
  idByIndex: ReadonlyMap<number, string>,
  cap: number,
  attribution: Attribution | null,
): NoteItem[] {
  if (!Array.isArray(value)) return [];
  const out: NoteItem[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const text = nonEmpty(raw.text);
    if (text === null) continue;
    const speakerIds = attribution ? idsOfRefs(attribution, raw.speakerRefs) : [];
    out.push({
      text,
      sourceSegmentIds: mapSources(raw.src, idByIndex),
      ...(speakerIds.length > 0 ? { speakerIds } : {}),
    });
    if (out.length >= cap) break;
  }
  return out;
}

function actionItems(
  value: unknown,
  idByIndex: ReadonlyMap<number, string>,
  cap: number,
  attribution: Attribution | null,
): ActionItem[] {
  if (!Array.isArray(value)) return [];
  const out: ActionItem[] = [];
  for (const raw of value) {
    if (!isRecord(raw)) continue;
    const task = nonEmpty(raw.task);
    if (task === null) continue;
    // Attribution mode: a valid ownerRef names the owner speaker; an empty owner is filled with the prompt name.
    const ownerRef = attribution ? idsOfRefs(attribution, [raw.ownerRef])[0] : undefined;
    const ownerIndex = ownerRef !== undefined ? attribution?.refById.get(ownerRef) : undefined;
    const owner = nonEmpty(raw.owner) ?? (ownerIndex !== undefined ? (attribution?.names[ownerIndex] ?? null) : null);
    out.push({
      owner,
      task,
      due: nonEmpty(raw.due),
      sourceSegmentIds: mapSources(raw.src, idByIndex),
      ...(ownerRef !== undefined ? { ownerSpeakerId: ownerRef } : {}),
    });
    if (out.length >= cap) break;
  }
  return out;
}

/**
 * Validate the model output and repair what can be repaired instead of failing: invalid items are dropped,
 * `src` line numbers are mapped to segment ids (via `segment.index`), lists are truncated to the caps of `kind`,
 * a missing title falls back to a localized default.
 * With `attribution` (speaker mode) `speakerRefs` / `ownerRef` are mapped to speaker ids; without it those model
 * fields are ignored and never appear in the result.
 * Returns null only if the value is not an object or has neither title nor overview (caller -> NOTES_FAILED).
 */
export function validateNotesBody(
  value: unknown,
  segments: readonly TranscriptSegment[],
  kind: NotesKind,
  language: LanguageCode,
  attribution: Attribution | null = null,
  /** The user's bookmarks (§22.4): every one gets exactly one moment of kind "bookmark". */
  bookmarks: readonly Bookmark[] = [],
): NotesBody | null {
  if (!isRecord(value)) return null;
  const title = nonEmpty(value.title);
  const overview = nonEmpty(value.overview);
  if (title === null && overview === null) return null;

  const idByIndex = new Map<number, string>();
  for (const s of segments) idByIndex.set(s.index, s.id);
  const caps = NOTES_CAPS[kind];

  const keywords = cleanKeywords(value.keywords);
  const segmentByIndex = new Map<number, TranscriptSegment>();
  for (const s of segments) segmentByIndex.set(s.index, s);
  const moments = cleanMoments(value.moments, segmentByIndex, MAX_MOMENTS[kind], bookmarks, kind === 'final' && bookmarks.length > 0);

  return {
    title: title ?? fallbackTitle(language),
    overview: overview ?? '',
    keyPoints: noteItems(value.keyPoints, idByIndex, caps.keyPoints, attribution),
    decisions: noteItems(value.decisions, idByIndex, caps.decisions, attribution),
    actionItems: actionItems(value.actionItems, idByIndex, caps.actionItems, attribution),
    openQuestions: noteItems(value.openQuestions, idByIndex, caps.openQuestions, attribution),
    ...(keywords ? { keywords } : {}),
    ...(moments.length > 0 ? { moments } : {}),
  };
}
