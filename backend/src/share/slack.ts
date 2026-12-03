import type { MeetingNotes } from '@p01/shared';
import { notesLabels } from '../export/notes-labels';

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
    if (length <= max) return out;
    budget -= length - max;
  }
}

const oneLine = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * Block Kit message of a meeting summary: title, overview, decisions, action items and an "Open in Minuvo" button.
 * Never contains the transcript. All user text is mrkdwn-escaped.
 */
export function buildSlackMessage(notes: MeetingNotes, sessionUrl: string): SlackMessage {
  const l = notesLabels(notes.language);
  const none = l.noneMd.replace(/_/g, '');
  const section = (heading: string, body: string): unknown => ({
    type: 'section',
    text: { type: 'mrkdwn', text: truncate(`*${escapeMrkdwn(heading)}*\n${body}`, SLACK_SECTION_MAX) },
  });
  const bullets = (lines: string[]): string => (lines.length === 0 ? escapeMrkdwn(none) : lines.map((t) => `• ${escapeMrkdwn(oneLine(t))}`).join('\n'));
  const stated = (v: string | null): string => (v !== null && v.trim() !== '' ? oneLine(v) : l.notStated);

  const title = oneLine(notes.title) || l.notesWord;
  const overview = notes.overview.trim();
  const actions = notes.actionItems.map((a) => `• *${escapeMrkdwn(stated(a.owner))}* — ${escapeMrkdwn(oneLine(a.task))} — ${escapeMrkdwn(stated(a.due))}`);
  return {
    text: truncateEscaped(title, SLACK_SECTION_MAX),
    blocks: [
      { type: 'header', text: { type: 'plain_text', text: truncate(title, SLACK_HEADER_MAX), emoji: false } },
      section(l.overview, overview === '' ? escapeMrkdwn(none) : escapeMrkdwn(overview)),
      section(l.decisions, bullets(notes.decisions.map((d) => d.text))),
      section(l.actionItems, actions.length === 0 ? escapeMrkdwn(none) : actions.join('\n')),
      {
        type: 'actions',
        elements: [{ type: 'button', text: { type: 'plain_text', text: 'Open in Minuvo', emoji: false }, url: sessionUrl }],
      },
    ],
  };
}
