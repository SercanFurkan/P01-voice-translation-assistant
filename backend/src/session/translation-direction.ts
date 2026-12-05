import { LANGUAGE_CODES, MAX_TARGET_LANGUAGES, type LanguageCode, type SessionConfig } from '@p01/shared';

export interface TranslationPlan {
  /** Language the text is in as far as we know (null = unknown, let the model detect). */
  sourceLanguage: LanguageCode | null;
  targetLanguage: LanguageCode;
}

/**
 * Decide how to translate a final segment detected as `detected` (ARCHITECTURE §3 step 5).
 *  - bidirectional: detected == target -> source; otherwise -> target
 *  - one-way:       detected == target -> skipped (null); otherwise -> target
 * Unknown (null) or third languages translate to the target with the detected language as hint.
 * For skipped segments the caller records `config.targetLanguage` as the translation language.
 */
export function planTranslation(
  detected: LanguageCode | null,
  config: Pick<SessionConfig, 'sourceLanguage' | 'targetLanguage' | 'bidirectional'>,
): TranslationPlan | null {
  if (detected !== null && detected === config.targetLanguage) {
    if (!config.bidirectional) return null;
    return { sourceLanguage: detected, targetLanguage: config.sourceLanguage };
  }
  return { sourceLanguage: detected, targetLanguage: config.targetLanguage };
}

/**
 * Extra target languages for a final detected as `detected` (ARCHITECTURE §22.1): every extra language except the
 * segment's own; unknown language -> all of them. They are translated from the original text and are independent of
 * the primary plan (also when the primary is skipped).
 */
export function extraLanguagesFor(
  detected: LanguageCode | null,
  config: Pick<SessionConfig, 'extraTargetLanguages'>,
): LanguageCode[] {
  const extras = config.extraTargetLanguages ?? [];
  return detected === null ? [...extras] : extras.filter((l) => l !== detected);
}

/** Extra target languages of a v3 session.start (§22.1): distinct codes, none equal to the source or the target. */
export function checkExtraTargetLanguages(
  input: readonly string[] | undefined,
  sourceLanguage: LanguageCode,
  targetLanguage: LanguageCode,
): { ok: true; languages: LanguageCode[] } | { ok: false; reason: string } {
  if (input === undefined || input.length === 0) return { ok: true, languages: [] };
  if (input.length > MAX_TARGET_LANGUAGES - 1) {
    return { ok: false, reason: `At most ${MAX_TARGET_LANGUAGES - 1} extra target languages are allowed.` };
  }
  const seen = new Set<string>();
  for (const code of input) {
    if (!(LANGUAGE_CODES as readonly string[]).includes(code)) return { ok: false, reason: 'Extra target language not supported.' };
    if (code === sourceLanguage || code === targetLanguage) {
      return { ok: false, reason: 'Extra target languages must differ from the source and the target language.' };
    }
    if (seen.has(code)) return { ok: false, reason: 'Extra target languages must be distinct.' };
    seen.add(code);
  }
  return { ok: true, languages: [...input] as LanguageCode[] };
}
