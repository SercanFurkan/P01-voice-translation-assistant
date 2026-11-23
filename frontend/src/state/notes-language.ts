import { DEFAULT_NOTES_LANGUAGE, type LanguageCode } from '@p01/shared';

/** What the user picked for the notes language at setup. null = "use the default rule". */
export type NotesLanguageChoice = LanguageCode | 'both' | null;

/** Default rule (ARCHITECTURE §12.3): Turkish when it is part of the pair, otherwise the target language. */
export function defaultNotesLanguage(
  source: LanguageCode,
  target: LanguageCode,
  preferred: LanguageCode = DEFAULT_NOTES_LANGUAGE,
): LanguageCode {
  return source === preferred || target === preferred ? preferred : target;
}

/** True when `choice` can still be offered for this language pair. */
export function isChoiceValidFor(choice: NotesLanguageChoice, source: LanguageCode, target: LanguageCode): boolean {
  return choice === null || choice === 'both' || choice === source || choice === target;
}

/** The ordered `notesLanguages` for session.start. [0] is the primary language. */
export function resolveNotesLanguages(
  source: LanguageCode,
  target: LanguageCode,
  choice: NotesLanguageChoice,
): LanguageCode[] {
  const primary = defaultNotesLanguage(source, target);
  const other = primary === source ? target : source;
  if (choice === 'both') return [primary, other];
  if (choice !== null && choice !== primary && isChoiceValidFor(choice, source, target)) return [choice];
  return [primary];
}

/** The option that is selected in the UI (the default rule when nothing valid was chosen). */
export function effectiveNotesChoice(
  source: LanguageCode,
  target: LanguageCode,
  choice: NotesLanguageChoice,
): LanguageCode | 'both' {
  if (choice === 'both') return 'both';
  return resolveNotesLanguages(source, target, choice)[0] ?? target;
}
