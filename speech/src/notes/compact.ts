import { LANGUAGES } from '@p01/shared';
import type { LanguageCode, SessionConfig, TranscriptSegment } from '@p01/shared';
import type { Attribution } from './speakers';

export function languageName(code: LanguageCode): string {
  return LANGUAGES.find((l) => l.code === code)?.englishName ?? code;
}

/** Neutralise angle brackets so data can never close or open a prompt tag. */
export function escapeAngles(text: string): string {
  return text.replace(/</gu, '&lt;').replace(/>/gu, '&gt;');
}

/** Sentence appended to every system prompt that receives escaped input. */
export const ANGLE_ESCAPE_NOTE =
  'In the input, &lt; and &gt; stand for < and >; write the real characters < and > in your output.';

/** Reverse escapeAngles on model output (only &lt; and &gt;; `&` is never escaped, so it is left alone). */
export function unescapeAngles(text: string): string {
  return text.replace(/&lt;/gu, '<').replace(/&gt;/gu, '>');
}

/** Unescape every string (values, array items) of a parsed JSON value. Object keys are untouched. */
export function unescapeAnglesDeep(value: unknown): unknown {
  if (typeof value === 'string') return unescapeAngles(value);
  if (Array.isArray(value)) return value.map(unescapeAnglesDeep);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, unescapeAnglesDeep(v)]));
  }
  return value;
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
 * In attribution mode a segment with a known speaker gets the name as prefix: `[index] (lang) Name: text`.
 */
export function formatCompactLine(segment: TranscriptSegment, attribution?: Attribution | null): string {
  const text = escapeAngles(oneLine(segment.text));
  const ref = attribution && segment.speakerId !== undefined ? attribution.refById.get(segment.speakerId) : undefined;
  const prefix = ref !== undefined && attribution ? `${escapeAngles(attribution.names[ref] as string)}: ` : '';
  return `[${segment.index}] (${segment.language ?? '??'}) ${prefix}${text}`;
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
export function compactLines(segments: readonly TranscriptSegment[], attribution?: Attribution | null): string[] {
  return segments.filter(isUsableSegment).map((s) => formatCompactLine(s, attribution));
}

/** The `<speakers>` block in attribution mode (ref: name, names angle-escaped); nothing otherwise. */
export function speakersBlockLines(attribution: Attribution | null | undefined): string[] {
  if (!attribution) return [];
  return ['<speakers>', ...attribution.names.map((n, i) => `${i}: ${escapeAngles(n)}`), '</speakers>'];
}

/** Full compact message for the final notes call. */
export function buildCompactTranscript(
  config: Pick<SessionConfig, 'sourceLanguage' | 'targetLanguage'>,
  startedAt: string,
  notesLanguage: LanguageCode,
  segments: readonly TranscriptSegment[],
  attribution?: Attribution | null,
  /** Lines of the glossary block (glossaryBlockLines); none = the message is as it was. */
  glossary: readonly string[] = [],
  /** Lines of the user_bookmarks block (bookmarkBlockLines); none = the message is as it was. */
  bookmarks: readonly string[] = [],
): string {
  return [
    ...buildCompactHeader(config, startedAt, notesLanguage),
    ...speakersBlockLines(attribution),
    ...glossary,
    ...bookmarks,
    '<transcript>',
    ...compactLines(segments, attribution),
    '</transcript>',
  ].join('\n');
}
