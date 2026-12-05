import { LANGUAGES, type LanguageCode, type SessionConfig, type TranscriptSegment } from '@p01/shared';

export interface RenderOptions {
  /** IANA time zone for dates (default: the server's local zone). Tests pass "UTC". */
  timeZone?: string;
}

const pad2 = (n: number): string => String(n).padStart(2, '0');

/** 83_000 -> "00:01:23" (floor to whole seconds). */
export function formatClock(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  return `${pad2(Math.floor(total / 3600))}:${pad2(Math.floor((total % 3600) / 60))}:${pad2(total % 60)}`;
}

/** "2026-11-20 14:03" in the given time zone. */
export function formatDateTime(iso: string, timeZone?: string): string {
  const p = dateParts(iso, timeZone);
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
}

/** "2026-11-20-1403" for file names. */
export function formatStamp(iso: string, timeZone?: string): string {
  const p = dateParts(iso, timeZone);
  return `${p.year}-${p.month}-${p.day}-${p.hour}${p.minute}`;
}

function dateParts(iso: string, timeZone?: string): Record<'year' | 'month' | 'day' | 'hour' | 'minute', string> {
  const date = new Date(iso);
  const out = { year: '0000', month: '00', day: '00', hour: '00', minute: '00' };
  if (Number.isNaN(date.getTime())) return out;
  const parts = new Intl.DateTimeFormat('en-GB', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(date);
  for (const part of parts) {
    if (part.type in out) (out as Record<string, string>)[part.type] = part.value;
  }
  // Some ICU versions render midnight as "24".
  if (out.hour === '24') out.hour = '00';
  return out;
}

/** "Türkçe (tr)". Unknown codes fall back to the code itself. */
export function languageLabel(code: LanguageCode | null): string {
  if (code === null) return 'unknown';
  const info = LANGUAGES.find((l) => l.code === code);
  return info ? `${info.nativeName} (${code})` : code;
}

/** "Türkçe (tr) ⇄ English (en)" or "Türkçe (tr) → English (en)". */
export function languagePair(config: Pick<SessionConfig, 'sourceLanguage' | 'targetLanguage' | 'bidirectional'>): string {
  const arrow = config.bidirectional ? '⇄' : '→';
  return `${languageLabel(config.sourceLanguage)} ${arrow} ${languageLabel(config.targetLanguage)}`;
}

/**
 * Backslash-escape Markdown specials in a speaker name: backslash, `*`, `_`, backtick, `[`, `]`, `<`, `>`, `|`, `~`
 * (ARCHITECTURE §17.5). Bare URLs must not turn into links either: the colon of `scheme://` and the dot after a
 * leading `www` are escaped too (`https\://example.com`, `www\.example.com`). Names are single-lined first.
 */
export function escapeMarkdown(text: string): string {
  return singleLine(text)
    .replace(/[\\*_`[\]<>|~]/g, '\\$&')
    .replace(/:(?=\/\/)/g, '\\:')
    .replace(/\b(www)\./gi, '$1\\.');
}

/** Collapse line breaks so one segment is one line in the exports. */
export function singleLine(text: string): string {
  return text.replace(/\s*[\r\n]+\s*/g, ' ').trim();
}

export const TRANSLATION_UNAVAILABLE = '[translation unavailable]';
export const TRANSLATION_PENDING = '[translation pending]';

/** Text of a segment's translation line, or null when there is none to show (skipped / no translation). */
export function translationLine(segment: TranscriptSegment): { language: LanguageCode; text: string } | null {
  const t = segment.translation;
  if (!t || t.status === 'skipped') return null;
  if (t.status === 'done' && t.text !== null) return { language: t.language, text: singleLine(t.text) };
  if (t.status === 'failed') return { language: t.language, text: TRANSLATION_UNAVAILABLE };
  return { language: t.language, text: TRANSLATION_PENDING };
}

/**
 * Lines of the translations into extra target languages (§22.1), config order. Same placeholders as the primary line,
 * so a missing translation stays visible. Empty for a segment without extra translations.
 */
export function extraTranslationLines(segment: TranscriptSegment): Array<{ language: LanguageCode; text: string }> {
  const lines: Array<{ language: LanguageCode; text: string }> = [];
  for (const t of segment.extraTranslations ?? []) {
    if (t.status === 'skipped') continue;
    const text = t.status === 'done' && t.text !== null ? singleLine(t.text) : t.status === 'failed' ? TRANSLATION_UNAVAILABLE : TRANSLATION_PENDING;
    lines.push({ language: t.language, text });
  }
  return lines;
}

/** `meeting-2026-11-20-1403-7f3c9a1b.md` */
export function transcriptFilename(
  view: { startedAt: string; sessionId: string },
  ext: 'md' | 'txt',
  options: RenderOptions = {},
): string {
  return `meeting-${formatStamp(view.startedAt, options.timeZone)}-${view.sessionId.slice(0, 8)}.${ext}`;
}

/** `notes-2026-11-20-1403-7f3c9a1b.md`, or `...-7f3c9a1b-en.md` for one language. */
export function notesFilename(
  view: { startedAt: string; sessionId: string },
  lang: LanguageCode | 'all' = 'all',
  options: RenderOptions = {},
): string {
  const suffix = lang === 'all' ? '' : `-${lang}`;
  return `notes-${formatStamp(view.startedAt, options.timeZone)}-${view.sessionId.slice(0, 8)}${suffix}.md`;
}

/** `meeting-2026-11-20-1403-7f3c9a1b.pdf`, or `...-7f3c9a1b-en.pdf` for one language (no suffix for `all`). */
export function exportFilename(
  view: { startedAt: string; sessionId: string },
  ext: 'pdf' | 'docx' | 'zip',
  lang: LanguageCode | 'all' = 'all',
  options: RenderOptions = {},
): string {
  const suffix = lang === 'all' ? '' : `-${lang}`;
  return `meeting-${formatStamp(view.startedAt, options.timeZone)}-${view.sessionId.slice(0, 8)}${suffix}.${ext}`;
}
