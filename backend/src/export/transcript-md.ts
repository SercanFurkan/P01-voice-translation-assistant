import type { SessionView } from '../session/view';
import { formatClock, formatDateTime, languagePair, singleLine, translationLine, type RenderOptions } from './format';
import { renderSummarySection } from './summary-md';

/** Markdown transcript (ARCHITECTURE §6.2). Includes the summary section when it is ready. */
export function renderTranscriptMarkdown(view: SessionView, options: RenderOptions = {}): string {
  const out: string[] = [
    `# Meeting transcript — ${formatDateTime(view.startedAt, options.timeZone)}`,
    `- Session: ${view.sessionId}`,
    `- Languages: ${languagePair(view.config)}`,
    `- Duration: ${formatClock(view.durationMs)}`,
    '',
  ];
  if (view.summary) out.push(renderSummarySection(view.summary));
  out.push('## Transcript', '');
  if (view.segments.length === 0) out.push('_No speech was transcribed._', '');
  for (const s of view.segments) {
    const lang = s.language ?? 'unknown';
    out.push(`**[${formatClock(s.startMs)}] (${lang})** ${singleLine(s.text)}`);
    const t = translationLine(s);
    if (t) out.push(`> **(${t.language})** ${t.text}`);
    out.push('');
  }
  return out.join('\n').trimEnd() + '\n';
}
