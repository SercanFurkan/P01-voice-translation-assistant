import { LANGUAGES } from '@p01/shared';
import type { LanguageCode, SessionConfig, TranscriptSegment } from '@p01/shared';

export function languageName(code: LanguageCode): string {
  return LANGUAGES.find((l) => l.code === code)?.englishName ?? code;
}

/** Neutralise angle brackets so data can never close or open a prompt tag. */
export function escapeAngles(text: string): string {
  return text.replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

function oneLine(text: string): string {
  return text.replace(/\s+/gu, ' ').trim();
}

/** True if the segment has any text worth sending to the model. */
export function isUsableSegment(segment: TranscriptSegment): boolean {
  return segment.text.trim().length > 0;
}

/**
 * One compact transcript line: `[index] (lang) text`. Originals only: no translation, no id, no timestamp.
 * Whitespace is collapsed; an unknown language renders as `??`.
 */
export function formatCompactLine(segment: TranscriptSegment): string {
  return `[${segment.index}] (${segment.language ?? '??'}) ${escapeAngles(oneLine(segment.text))}`;
}

/** Header lines shared by the final and live prompts (ARCHITECTURE §12.9). */
export function buildCompactHeader(
  config: Pick<SessionConfig, 'sourceLanguage' | 'targetLanguage'>,
  startedAt: string,
  notesLanguage: LanguageCode,
): string[] {
  const spoken = [config.sourceLanguage, config.targetLanguage].filter((c, i, all) => all.indexOf(c) === i);
  return [
    `Meeting date: ${startedAt.slice(0, 10)}`,
    `Languages spoken: ${spoken.map(languageName).join(', ')}`,
    `Write the notes in: ${languageName(notesLanguage)}`,
  ];
}

/** Compact transcript lines for the usable (non-empty) segments, in the given order. */
export function compactLines(segments: readonly TranscriptSegment[]): string[] {
  return segments.filter(isUsableSegment).map(formatCompactLine);
}

/** Full compact message for the final notes call. */
export function buildCompactTranscript(
  config: Pick<SessionConfig, 'sourceLanguage' | 'targetLanguage'>,
  startedAt: string,
  notesLanguage: LanguageCode,
  segments: readonly TranscriptSegment[],
): string {
  return [
    ...buildCompactHeader(config, startedAt, notesLanguage),
    '<transcript>',
    ...compactLines(segments),
    '</transcript>',
  ].join('\n');
}
