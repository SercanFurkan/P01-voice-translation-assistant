import type { MeetingSummary } from '@p01/shared';
import { formatDateTime, singleLine, type RenderOptions } from './format';

const cell = (s: string | null): string => (s === null || s.trim() === '' ? '—' : singleLine(s).replace(/\|/g, '\\|'));

/** Key points, decisions and action items; `h` is the heading prefix (e.g. "###"). */
function renderDetails(summary: MeetingSummary, h: string): string[] {
  const out: string[] = [];
  if (summary.keyPoints.length > 0) {
    out.push(`${h} Key points`, '', ...summary.keyPoints.map((k) => `- ${singleLine(k)}`), '');
  }
  out.push(`${h} Decisions`, '');
  out.push(...(summary.decisions.length > 0 ? summary.decisions.map((d) => `- ${singleLine(d.text)}`) : ['_None._']), '');
  out.push(`${h} Action items`, '');
  if (summary.actionItems.length > 0) {
    out.push('| Owner | Task | Due |', '|---|---|---|');
    for (const a of summary.actionItems) out.push(`| ${cell(a.owner)} | ${cell(a.task)} | ${cell(a.due)} |`);
    out.push('');
  } else {
    out.push('_None._', '');
  }
  return out;
}

/** The "## Summary" section placed above the transcript. */
export function renderSummarySection(summary: MeetingSummary): string {
  return ['## Summary', '', `**${singleLine(summary.title)}**`, '', summary.overview.trim(), '', ...renderDetails(summary, '###')].join('\n');
}

/** Standalone `summary.md`. */
export function renderSummaryDocument(summary: MeetingSummary, options: RenderOptions = {}): string {
  const out = [
    `# ${singleLine(summary.title)}`,
    '',
    `- Session: ${summary.sessionId}`,
    `- Generated: ${formatDateTime(summary.generatedAt, options.timeZone)}`,
    `- Model: ${summary.model}`,
    '',
    summary.overview.trim(),
    '',
    ...renderDetails(summary, '##'),
  ];
  return out.join('\n').trimEnd() + '\n';
}

/** Plain-text variant used inside transcript.txt. */
export function renderSummaryText(summary: MeetingSummary): string {
  const out: string[] = [`SUMMARY: ${singleLine(summary.title)}`, '', summary.overview.trim(), ''];
  if (summary.keyPoints.length > 0) out.push('Key points:', ...summary.keyPoints.map((k) => `  - ${singleLine(k)}`), '');
  out.push('Decisions:');
  out.push(...(summary.decisions.length > 0 ? summary.decisions.map((d) => `  - ${singleLine(d.text)}`) : ['  (none)']), '');
  out.push('Action items:');
  if (summary.actionItems.length > 0) {
    for (const a of summary.actionItems) {
      out.push(`  - ${singleLine(a.task)} (owner: ${a.owner ?? 'unassigned'}; due: ${a.due ?? 'no date'})`);
    }
  } else out.push('  (none)');
  out.push('');
  return out.join('\n');
}
