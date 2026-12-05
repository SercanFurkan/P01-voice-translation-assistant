import type { SessionView } from '../session/view';
import { activeSpeakers, speakerIndex } from '../speakers/resolve';
import { escapeMarkdown, extraTranslationLines, formatClock, formatDateTime, languagePair, singleLine, translationLine, type RenderOptions } from './format';
import { renderNotesForTranscript } from './notes-md';

/**
 * Markdown transcript (ARCHITECTURE §6.2, §17.5). Includes one notes block per ready variant (§12.8).
 * With speakers: a `- Speakers:` header line (active roots, ordinal order) and `**[00:00:05] Ayşe (tr)** ...` lines;
 * a segment without a speaker keeps `**[00:00:05] (tr)** ...`. Without any speaker the output is as before.
 */
export function renderTranscriptMarkdown(view: SessionView, options: RenderOptions = {}): string {
  const index = speakerIndex(view.speakers);
  const active = activeSpeakers(view.speakers, view.segments);
  const out: string[] = [
    `# Meeting transcript — ${formatDateTime(view.startedAt, options.timeZone)}`,
    `- Session: ${view.sessionId}`,
    `- Languages: ${languagePair(view.config)}`,
    `- Duration: ${formatClock(view.durationMs)}`,
    ...(active.length > 0 ? [`- Speakers: ${active.map((s) => escapeMarkdown(s.displayName ?? s.label)).join(', ')}`] : []),
    '',
  ];
  out.push(...renderNotesForTranscript(view));
  out.push('## Transcript', '');
  if (view.segments.length === 0) out.push('_No speech was transcribed._', '');
  for (const s of view.segments) {
    const lang = s.language ?? 'unknown';
    const who = s.speakerId === undefined ? undefined : index.name(s.speakerId);
    out.push(`**[${formatClock(s.startMs)}] ${who === undefined ? '' : `${escapeMarkdown(who)} `}(${lang})** ${singleLine(s.text)}`);
    const t = translationLine(s);
    if (t) out.push(`> **(${t.language})** ${t.text}`);
    for (const x of extraTranslationLines(s)) out.push(`> **(${x.language})** ${x.text}`);
    out.push('');
  }
  return out.join('\n').trimEnd() + '\n';
}
