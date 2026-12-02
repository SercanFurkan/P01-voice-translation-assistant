import type { MeetingNotes, TranscriptSegment } from '@p01/shared';
import { formatClock } from '../../state/session-store';
import { readKeywords } from './PrintNotes';

export interface NotesMarkdownInput {
  /** Null when the notes are not ready: the page then holds the transcript only. */
  notes: MeetingNotes | null;
  segments: readonly TranscriptSegment[];
  /** Shown under the title when given. */
  date?: Date | null;
}

const BACKSLASH = String.fromCharCode(92);
const INLINE_MARKERS = new RegExp('[' + BACKSLASH + BACKSLASH + '`*_\\[\\]<>|]', 'g');
const BLOCK_MARKER = /^(#{1,6}(?=\s)|[-+](?=\s)|(\d+)\.(?=\s))/;

/**
 * Makes plain text safe to place in a Markdown line: inline markers are escaped, block markers only
 * at the start of the line, and line breaks become spaces so one item stays one line.
 * Letters of any script (including right to left text) are never touched.
 */
export function escapeMarkdown(text: string): string {
  const oneLine = text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
  const inline = oneLine.replace(INLINE_MARKERS, (ch) => BACKSLASH + ch);
  return inline.replace(BLOCK_MARKER, (marker, _all, digits?: string) =>
    digits ? digits + BACKSLASH + '.' : BACKSLASH + marker,
  );
}

function formatDate(date: Date): string {
  return date.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
}

/** `minuvo-notes-YYYY-MM-DD.md` in the user's local date. */
export function notesFilename(date: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `minuvo-notes-${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}.md`;
}

function bullets(items: readonly { text: string }[]): string[] {
  return items.map((item) => `- ${escapeMarkdown(item.text)}`);
}

function actionLine(item: MeetingNotes['actionItems'][number]): string {
  const who = item.owner?.trim() ? `${escapeMarkdown(item.owner)}: ` : '';
  const when = item.due?.trim() ? ` (due: ${escapeMarkdown(item.due)})` : '';
  return `- [ ] ${who}${escapeMarkdown(item.task)}${when}`;
}

function transcriptBlock(segments: readonly TranscriptSegment[]): string[] {
  const lines = ['## Transcript', '', '<details>', '<summary>Show the full transcript</summary>', ''];
  for (const segment of segments) {
    lines.push(`**${formatClock(segment.startMs)}** ${escapeMarkdown(segment.text)}`);
    const translation = segment.translation?.text?.trim();
    if (translation) lines.push(`> ${escapeMarkdown(translation)}`);
    lines.push('');
  }
  lines.push('</details>');
  return lines;
}

/**
 * Notion friendly Markdown: title as H1, then Summary, Keywords, Key points, Decisions, Action items
 * (as to-dos), Open questions and the transcript collapsed under its own heading.
 * The same text is used for the Notion clipboard copy and for the NotebookLM source file.
 */
export function buildNotesMarkdown({ notes, segments, date = null }: NotesMarkdownInput): string {
  const out: string[] = [];
  const section = (title: string, body: string[]) => {
    if (body.length === 0) return;
    out.push(`## ${title}`, '', ...body, '');
  };

  out.push(`# ${notes?.title.trim() ? escapeMarkdown(notes.title) : 'Meeting notes'}`, '');
  if (date) out.push(`*${formatDate(date)}*`, '');

  if (notes) {
    const keywords = readKeywords(notes);
    section('Summary', notes.overview.trim() ? [escapeMarkdown(notes.overview)] : []);
    if (keywords.length > 0) out.push(`**Keywords:** ${keywords.map(escapeMarkdown).join(', ')}`, '');
    section('Key points', bullets(notes.keyPoints));
    section('Decisions', bullets(notes.decisions));
    section('Action items', notes.actionItems.map(actionLine));
    section('Open questions', bullets(notes.openQuestions));
  } else {
    out.push('The notes are not ready yet.', '');
  }

  if (segments.length > 0) out.push(...transcriptBlock(segments));
  while (out.length > 0 && out[out.length - 1] === '') out.pop();
  return `${out.join('\n')}\n`;
}
