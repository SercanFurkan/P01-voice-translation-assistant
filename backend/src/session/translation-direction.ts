import type { LanguageCode, SessionConfig } from '@p01/shared';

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
