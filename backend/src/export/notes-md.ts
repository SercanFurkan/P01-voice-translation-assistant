import { LANGUAGES, type ActionItem, type LanguageCode, type MeetingNotes, type NoteItem, type NoteMoment, type NotesDownloadLanguage, type TranscriptSegment } from '@p01/shared';
import type { SessionView } from '../session/view';
import { speakerIndex, type SpeakerIndex } from '../speakers/resolve';
import { escapeMarkdown, formatClock, formatDateTime, languagePair, singleLine, type RenderOptions } from './format';
import { notesLabels, type NotesLabels } from './notes-labels';

/** What an export contains: ready final variants, or (fallback) the labelled live draft. */
export interface NotesSelection {
  notes: MeetingNotes[];
  draft: boolean;
}

/**
 * Pick the notes to export (§12.6): `all` = every ready final variant in variants order; a language = that variant.
 * If no final variant is ready and the session is over, the live draft is used (clearly labelled), but only when it
 * matches the requested language. Null = nothing to export.
 */
export function selectNotes(view: SessionView, lang: NotesDownloadLanguage = 'all'): NotesSelection | null {
  const finals = lang === 'all' ? view.finalNotes : view.finalNotes.filter((n) => n.language === lang);
  if (finals.length > 0) return { notes: finals, draft: false };
  const over = view.state === 'ended' || view.state === 'failed';
  const draft = view.liveNotes;
  if (draft && over && view.finalNotes.length === 0 && (lang === 'all' || lang === draft.language)) {
    return { notes: [draft], draft: true };
  }
  return null;
}

const nativeName = (code: LanguageCode): string => LANGUAGES.find((l) => l.code === code)?.nativeName ?? code;

const cell = (s: string | null, labels: NotesLabels): string =>
  s === null || s.trim() === '' ? labels.notStated : singleLine(s).replace(/\|/g, '\\|');

/** Time (ms) of the earliest supporting segment, or null when none of the ids resolves. */
export function sourceTimeMs(ids: readonly string[], segments: readonly TranscriptSegment[]): number | null {
  let best: number | null = null;
  for (const id of ids) {
    const seg = segments.find((s) => s.id === id);
    if (seg && (best === null || seg.startMs < best)) best = seg.startMs;
  }
  return best;
}

const NO_SPEAKERS: SpeakerIndex = speakerIndex([]);

/** Current names of the (root) speakers behind a note item, de-duplicated, unknown ids dropped. Empty = show none. */
function itemSpeakerNames(item: NoteItem, speakers: SpeakerIndex): string[] {
  const names = (item.speakerIds ?? []).flatMap((id) => {
    const name = speakers.name(id);
    return name === undefined ? [] : [name];
  });
  return [...new Set(names)];
}

/**
 * Owner to show for an action item: the speaker's CURRENT name, else the owner text from generation time. Defensive
 * rule (ARCHITECTURE §17.5): a channel "Others" says where the audio came from, not who owns the task, so when
 * `ownerSpeakerId` resolves to one and an owner text exists, the text wins.
 */
export function ownerName(
  a: ActionItem,
  speakers: Pick<SpeakerIndex, 'name'> & { isChannelRemote?(id: string): boolean },
): { name: string; fromSpeaker: boolean } | null {
  const text = a.owner !== null && a.owner.trim() !== '' ? { name: a.owner, fromSpeaker: false } : null;
  const fromSpeaker = a.ownerSpeakerId === undefined ? undefined : speakers.name(a.ownerSpeakerId);
  if (fromSpeaker !== undefined) {
    if (text && a.ownerSpeakerId !== undefined && speakers.isChannelRemote?.(a.ownerSpeakerId)) return text;
    return { name: fromSpeaker, fromSpeaker: true };
  }
  return text;
}

function bulletMd(item: NoteItem, segments: readonly TranscriptSegment[], speakers: SpeakerIndex): string {
  const t = sourceTimeMs(item.sourceSegmentIds, segments);
  const who = itemSpeakerNames(item, speakers);
  const whoPart = who.length > 0 ? ` _(${who.map(escapeMarkdown).join(', ')})_` : '';
  return `- ${singleLine(item.text)}${whoPart}${t === null ? '' : ` \`${formatClock(t)}\``}`;
}

/** `- 00:12:31 text` and, for a bookmarked moment, `- 00:12:31 [bookmark] text` (same line in Markdown and plain text). */
export function momentLine(m: NoteMoment, l: NotesLabels, indent = ''): string {
  return `${indent}- ${formatClock(m.atMs)} ${m.kind === 'bookmark' ? `${l.bookmarkMarker} ` : ''}${singleLine(m.text)}`;
}

/** Sections of one variant as Markdown lines; `h` is the heading prefix ("##" in notes.md, "###" in the transcript). */
export function renderNotesSections(
  notes: MeetingNotes,
  segments: readonly TranscriptSegment[],
  h: string,
  speakers: SpeakerIndex = NO_SPEAKERS,
): string[] {
  const l = notesLabels(notes.language);
  const out: string[] = [`${h} ${l.overview}`, notes.overview.trim() === '' ? l.noneMd : notes.overview.trim(), ''];
  const list = (title: string, items: NoteItem[]): void => {
    out.push(`${h} ${title}`, ...(items.length > 0 ? items.map((i) => bulletMd(i, segments, speakers)) : [l.noneMd]), '');
  };
  list(l.keyPoints, notes.keyPoints);
  // Notes without moments (legacy, or none found) render exactly as before: no heading, no "none" line.
  if (notes.moments && notes.moments.length > 0) out.push(`${h} ${l.keyMoments}`, ...notes.moments.map((m) => momentLine(m, l)), '');
  list(l.decisions, notes.decisions);
  out.push(`${h} ${l.actionItems}`);
  if (notes.actionItems.length > 0) {
    out.push(`| ${l.owner} | ${l.task} | ${l.due} | ${l.saidAt} |`, '|---|---|---|---|');
    for (const a of notes.actionItems) {
      const t = sourceTimeMs(a.sourceSegmentIds, segments);
      const owner = ownerName(a, speakers);
      const ownerCell = owner?.fromSpeaker ? escapeMarkdown(owner.name) : cell(a.owner, l);
      out.push(`| ${ownerCell} | ${cell(a.task, l)} | ${cell(a.due, l)} | ${t === null ? '' : formatClock(t)} |`);
    }
  } else out.push(l.noneMd);
  out.push('');
  list(l.openQuestions, notes.openQuestions);
  return out;
}

/** Everything in the notes header line except the draft marker. */
function metaLine(view: SessionView, notes: MeetingNotes, draft: boolean, options: RenderOptions): string {
  const l = notesLabels(notes.language);
  const parts = [
    l.notesWord,
    formatDateTime(view.startedAt, options.timeZone),
    `${l.duration} ${formatClock(view.durationMs)}`,
    languagePair(view.config),
  ];
  if (notes.origin === 'translated' && notes.translatedFrom) parts.push(l.translatedFrom(nativeName(notes.translatedFrom)));
  parts.push(notes.model);
  if (draft) parts.push(l.draftNote);
  return `_${parts.join(' · ')}_`;
}

/** Standalone `notes.md`: one block per variant, separated by `---`. */
export function renderNotesDocument(view: SessionView, selection: NotesSelection, options: RenderOptions = {}): string {
  const blocks = selection.notes.map((notes) =>
    [`# ${singleLine(notes.title)}`, metaLine(view, notes, selection.draft, options), '', ...renderNotesSections(notes, view.segments, '##', speakerIndex(view.speakers))]
      .join('\n')
      .trimEnd(),
  );
  return blocks.join('\n\n---\n\n') + '\n';
}

/** The notes blocks placed above the transcript in transcript.md (ready final variants only). */
export function renderNotesForTranscript(view: SessionView): string[] {
  const out: string[] = [];
  for (const notes of view.finalNotes) {
    const l = notesLabels(notes.language);
    out.push(`## ${l.notesWord} — ${singleLine(notes.title)} (${nativeName(notes.language)})`);
    if (notes.origin === 'translated' && notes.translatedFrom) out.push(`_${capitalize(l.translatedFrom(nativeName(notes.translatedFrom)))}_`);
    out.push(...renderNotesSections(notes, view.segments, '###', speakerIndex(view.speakers)));
  }
  return out;
}

const capitalize = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function actionLineTxt(a: ActionItem, l: NotesLabels, speakers: SpeakerIndex): string {
  const owner = ownerName(a, speakers);
  return `  - ${singleLine(a.task)} (${l.ownerInline}: ${owner ? singleLine(owner.name) : l.notStated}; ${l.dueInline}: ${a.due?.trim() ? singleLine(a.due) : l.notStated})`;
}

/** Plain-text blocks placed above the transcript in transcript.txt (ready final variants only). */
export function renderNotesText(view: SessionView): string[] {
  const out: string[] = [];
  const speakers = speakerIndex(view.speakers);
  for (const notes of view.finalNotes) {
    const l = notesLabels(notes.language);
    const time = (ids: string[]): string => {
      const t = sourceTimeMs(ids, view.segments);
      return t === null ? '' : ` [${formatClock(t)}]`;
    };
    const txtWho = (i: NoteItem): string => {
      const who = itemSpeakerNames(i, speakers);
      return who.length > 0 ? ` (${who.map(singleLine).join(', ')})` : '';
    };
    const items = (title: string, list: NoteItem[]): void => {
      out.push(`${title}:`, ...(list.length > 0 ? list.map((i) => `  - ${singleLine(i.text)}${txtWho(i)}${time(i.sourceSegmentIds)}`) : [`  ${l.noneTxt}`]), '');
    };
    out.push(`NOTES (${nativeName(notes.language)}): ${singleLine(notes.title)}`, '');
    out.push(`${l.overview}:`, notes.overview.trim() === '' ? `  ${l.noneTxt}` : notes.overview.trim().split(/\r?\n/).map((x) => `  ${x.trim()}`).join('\n'), '');
    items(l.keyPoints, notes.keyPoints);
    if (notes.moments && notes.moments.length > 0) out.push(`${l.keyMoments}:`, ...notes.moments.map((m) => momentLine(m, l, '  ')), '');
    items(l.decisions, notes.decisions);
    out.push(`${l.actionItems}:`, ...(notes.actionItems.length > 0 ? notes.actionItems.map((a) => actionLineTxt(a, l, speakers) + time(a.sourceSegmentIds)) : [`  ${l.noneTxt}`]), '');
    items(l.openQuestions, notes.openQuestions);
  }
  return out;
}
