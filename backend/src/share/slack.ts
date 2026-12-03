import type { MeetingNotes } from '@p01/shared';
import { notesLabels } from '../export/notes-labels';
import { ownerName } from '../export/notes-md';
import type { SpeakerIndex } from '../speakers/resolve';

/*
 * Slack Block Kit limits (checked 2026-12-03):
 * - section text: 3,000 characters max     https://docs.slack.dev/reference/block-kit/blocks/section-block
 * - header text: plain_text, 150 characters https://docs.slack.dev/reference/block-kit/blocks/header-block
 */
export const SLACK_SECTION_MAX = 3000;
export const SLACK_HEADER_MAX = 150;

export interface SlackMessage {
  /** Fallback for notifications and clients without blocks. */
  text: string;
  blocks: unknown[];
}

/** Cuts to at most `max` code points (never inside a surrogate pair); the cut text ends with "…" within the limit. */
export function truncate(text: string, max: number): string {
  const points = [...text];
  if (points.length <= max) return text;
  return points.slice(0, max - 1).join('') + '…';
}

/** mrkdwn control characters (https://docs.slack.dev/messaging/formatting-message-text/). */
export function escapeMrkdwn(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

/** Truncates the raw text first, then escapes; shrinks the raw text until the escaped result fits (a cut never splits an entity). */
export function truncateEscaped(text: string, max: number): string {
  let budget = max;
  for (;;) {
    const out = escapeMrkdwn(truncate(text, budget));
    const length = [...out].length;
    if (length <= max || budget <= 1) return length <= max ? out : '…';
    // An escape grows a character by at most 5 (`&amp;`), so excess / 5 is a safe step that keeps most of the text.
    budget = Math.max(1, budget - Math.ceil((length - max) / 5));
  }
}

/** Cuts already-escaped text to `max` code points without leaving half an entity (`&am`) at the end. */
export function truncateEscapedMarkup(escaped: string, max: number): string {
  if ([...escaped].length <= max) return escaped;
  const cut = [...escaped].slice(0, max - 1).join('');
  return cut.replace(/&(?:a(?:m(?:p)?)?|l(?:t)?|g(?:t)?)?$/, '') + '…';
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Block Kit message of a meeting summary: title, overview, decisions, action items and an "Open in Minuvo" button.
 * Never contains the transcript. All user text is mrkdwn-escaped.
 */
export function buildSlackMessage(notes: MeetingNotes, sessionUrl: string, speakers?: Pick<SpeakerIndex, 'name'>): SlackMessage {
  const l = notesLabels(notes.language);
  const none = l.noneMd.replace(/_/g, '');
  // `body` is a function of the budget so plain text is truncated BEFORE escaping; composed markup lines are cut at an entity boundary.
  const section = (heading: string, body: string | ((budget: number) => string)): unknown => {
    const head = `*${escapeMrkdwn(heading)}*\n`;
    const budget = SLACK_SECTION_MAX - [...head].length;
    return { type: 'section', text: { type: 'mrkdwn', text: head + (typeof body === 'function' ? body(budget) : truncateEscapedMarkup(body, budget)) } };
  };
  const bullets = (lines: string[]): string => (lines.length === 0 ? escapeMrkdwn(none) : lines.map((t) => `• ${escapeMrkdwn(oneLine(t))}`).join('\n'));
  const stated = (v: string | null): string => (v !== null && v.trim() !== '' ? oneLine(v) : l.notStated);

  const ownerLabel = (a: MeetingNotes['actionItems'][number]): string => {
    const o = ownerName(a, speakers ?? { name: () => undefined });
    return o ? oneLine(o.name) : l.notStated;
  };
  const title = oneLine(notes.title) || l.notesWord;
  const overview = notes.overview.trim();
  const actions = notes.actionItems.map((a) => `• *${escapeMrkdwn(ownerLabel(a))}* — ${escapeMrkdwn(oneLine(a.task))} — ${escapeMrkdwn(stated(a.due))}`);
  return {
    text: truncateEscaped(title, SLACK_SECTION_MAX),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: truncate(title, SLACK_HEADER_MAX), emoji: false } },
      section(l.overview, overview === '' ? escapeMrkdwn(none) : (budget) => truncateEscaped(overview, budget)),
      section(l.decisions, bullets(notes.decisions.map((d) => d.text))),
      section(l.actionItems, actions.length === 0 ? escapeMrkdwn(none) : actions.join('\n')),
      {
        type: 'actions',
        elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open in Minuvo', emoji: false }, url: sessionUrl }],
      },
    ],
  };
}
