import type { SessionView } from '../session/view';
import { formatClock, formatDateTime, languagePair, singleLine, translationLine, type RenderOptions } from './format';
import { renderNotesForTranscript } from './notes-md';

/** Markdown transcript (ARCHITECTURE §6.2). Includes one notes block per ready variant (ARCHITECTURE §12.8). */
export function renderTranscriptMarkdown(view: SessionView, options: RenderOptions = {}): string {
  const out: string[] = [
    `# Meeting transcript — ${formatDateTime(view.startedAt, options.timeZone)}`,
    `- Session: ${view.sessionId}`,
    `- Languages: ${languagePair(view.config)}`,
    `- Duration: ${formatClock(view.durationMs)}`,
    '',
  ];
  out.push(...renderNotesForTranscript(view));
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
