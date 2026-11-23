import type { SessionView } from '../session/view';
import { formatClock, formatDateTime, languagePair, singleLine, translationLine, type RenderOptions } from './format';
import { renderNotesText } from './notes-md';

/** Plain-text transcript. Translation lines are aligned under the original text. */
export function renderTranscriptText(view: SessionView, options: RenderOptions = {}): string {
  const out: string[] = [
    `Meeting transcript — ${formatDateTime(view.startedAt, options.timeZone)}`,
    `Session: ${view.sessionId}`,
    `Languages: ${languagePair(view.config)}`,
    `Duration: ${formatClock(view.durationMs)}`,
    '',
  ];
  out.push(...renderNotesText(view));
  out.push('TRANSCRIPT', '');
  if (view.segments.length === 0) out.push('(No speech was transcribed.)', '');
  for (const s of view.segments) {
    const stamp = `[${formatClock(s.startMs)}] `;
    out.push(`${stamp}(${s.language ?? 'unknown'}) ${singleLine(s.text)}`);
    const t = translationLine(s);
    if (t) out.push(`${' '.repeat(stamp.length)}(${t.language}) ${t.text}`);
  }
  return out.join('\n').trimEnd() + '\n';
}
