import { DEFAULT_NOTES_LANGUAGE, LANGUAGE_CODES, MAX_NOTES_LANGUAGES, type LanguageCode } from '@p01/shared';

type Pair = { sourceLanguage: LanguageCode; targetLanguage: LanguageCode };

/** Default rule (ARCHITECTURE §12.3): `tr ∈ {source, target} ? ["tr"] : [target]`. */
export function defaultNotesLanguages(pair: Pair): LanguageCode[] {
  const preferred = DEFAULT_NOTES_LANGUAGE;
  return pair.sourceLanguage === preferred || pair.targetLanguage === preferred ? [preferred] : [pair.targetLanguage];
}

/** "Both" = [default, the other session language]. */
export function bothNotesLanguages(pair: Pair): LanguageCode[] {
  const [first] = defaultNotesLanguages(pair);
  const other = first === pair.sourceLanguage ? pair.targetLanguage : pair.sourceLanguage;
  return [first!, other];
}

export type NotesLanguagesResult = { ok: true; languages: LanguageCode[] } | { ok: false; reason: string };

/**
 * Effective notes languages for a session. Omitted or empty -> default rule. Otherwise 1–MAX distinct codes, each
 * equal to the source, the target or (v3) an extra target language.
 */
export function resolveNotesLanguages(
  input: readonly string[] | undefined,
  pair: Pair,
  /** Extra target languages (§22.1): a notes language may also be one of them (translated from the primary). */
  extras: readonly string[] = [],
): NotesLanguagesResult {
  if (input === undefined || input.length === 0) return { ok: true, languages: defaultNotesLanguages(pair) };
  if (input.length > MAX_NOTES_LANGUAGES) return { ok: false, reason: `At most ${MAX_NOTES_LANGUAGES} notes languages are allowed.` };
  const seen = new Set<string>();
  for (const code of input) {
    if (!(LANGUAGE_CODES as readonly string[]).includes(code)) return { ok: false, reason: 'Notes language not supported.' };
    if (code !== pair.sourceLanguage && code !== pair.targetLanguage && !extras.includes(code)) {
      return { ok: false, reason: 'Notes languages must be the source, the target or an extra target language.' };
    }
    if (seen.has(code)) return { ok: false, reason: 'Notes languages must be distinct.' };
    seen.add(code);
  }
  return { ok: true, languages: [...input] as LanguageCode[] };
}

/** True for the source, the target or an extra target language of the session (languages notes may be written in). */
export function isSessionLanguage(
  config: { sourceLanguage: string; targetLanguage: string; extraTargetLanguages?: readonly string[] },
  language: string,
): boolean {
  return language === config.sourceLanguage || language === config.targetLanguage || (config.extraTargetLanguages ?? []).includes(language);
}
