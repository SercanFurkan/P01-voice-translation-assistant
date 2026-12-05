import type { SessionView } from '../session/view';
import { activeSpeakers, speakerIndex } from '../speakers/resolve';
import { extraTranslationLines, formatClock, formatDateTime, languagePair, singleLine, translationLine, type RenderOptions } from './format';
import { renderNotesText } from './notes-md';

/**
 * Plain-text transcript. Translation lines are aligned under the original text. With speakers: a `Speakers:` header
 * line and `[00:00:05] Ayşe (tr) ...` lines (ARCHITECTURE §17.5); without any speaker the output is as before.
 */
export function renderTranscriptText(view: SessionView, options: RenderOptions = {}): string {
  const index = speakerIndex(view.speakers);
  const active = activeSpeakers(view.speakers, view.segments);
  const out: string[] = [
    `Meeting transcript — ${formatDateTime(view.startedAt, options.timeZone)}`,
    `Session: ${view.sessionId}`,
    `Languages: ${languagePair(view.config)}`,
    `Duration: ${formatClock(view.durationMs)}`,
    ...(active.length > 0 ? [`Speakers: ${active.map((s) => singleLine(s.displayName ?? s.label)).join(', ')}`] : []),
    '',
  ];
  out.push(...renderNotesText(view));
  out.push('TRANSCRIPT', '');
  if (view.segments.length === 0) out.push('(No speech was transcribed.)', '');
  for (const s of view.segments) {
    const stamp = `[${formatClock(s.startMs)}] `;
    const who = s.speakerId === undefined ? undefined : index.name(s.speakerId);
    out.push(`${stamp}${who === undefined ? '' : `${singleLine(who)} `}(${s.language ?? 'unknown'}) ${singleLine(s.text)}`);
    const t = translationLine(s);
    if (t) out.push(`${' '.repeat(stamp.length)}(${t.language}) ${t.text}`);
    for (const x of extraTranslationLines(s)) out.push(`${' '.repeat(stamp.length)}(${x.language}) ${x.text}`);
  }
  return out.join('\n').trimEnd() + '\n';
}
