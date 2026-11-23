import type {
  ErrorInfo,
  LanguageCode,
  MeetingNotes,
  NotesInfo,
  NotesVariantState,
  TranscriptDownloads,
} from '@p01/shared';

export type FinalNotesByLanguage = Partial<Record<LanguageCode, MeetingNotes>>;

/** What the notes panel shows: one language, or every session language side by side. */
export type NotesView = LanguageCode | 'both';

export function variantOf(info: NotesInfo | null, language: LanguageCode): NotesVariantState | null {
  return info?.variants.find((variant) => variant.language === language) ?? null;
}

export function pendingLanguages(info: NotesInfo | null): LanguageCode[] {
  return info?.variants.filter((variant) => variant.status === 'pending').map((variant) => variant.language) ?? [];
}

/** Replaces (or appends) one variant, keeping the primary first. */
export function withVariant(info: NotesInfo | null, next: NotesVariantState): NotesInfo {
  const variants = info?.variants ?? [];
  const exists = variants.some((variant) => variant.language === next.language);
  return {
    variants: exists
      ? variants.map((variant) => (variant.language === next.language ? next : variant))
      : [...variants, next],
  };
}

export function pendingVariant(language: LanguageCode, origin: NotesVariantState['origin']): NotesVariantState {
  return { language, origin, status: 'pending', error: null };
}

export function failedVariant(
  language: LanguageCode,
  origin: NotesVariantState['origin'],
  error: ErrorInfo,
): NotesVariantState {
  return { language, origin, status: 'failed', error };
}

/** Keeps only the final notes whose variant is still reported as ready. */
export function onlyReady(finalNotes: FinalNotesByLanguage, info: NotesInfo): FinalNotesByLanguage {
  const next: FinalNotesByLanguage = {};
  for (const variant of info.variants) {
    const notes = finalNotes[variant.language];
    if (variant.status === 'ready' && notes) next[variant.language] = notes;
  }
  return next;
}

export function toFinalNotes(list: readonly MeetingNotes[]): FinalNotesByLanguage {
  const result: FinalNotesByLanguage = {};
  for (const notes of list) result[notes.language] = notes;
  return result;
}

/** Download URL for the current view; falls back to "all ready languages" for the combined view. */
export function notesDownloadUrl(downloads: TranscriptDownloads | null, view: NotesView): string | null {
  if (!downloads?.notes) return null;
  if (view === 'both') return downloads.notes;
  return `${downloads.notes}${downloads.notes.includes('?') ? '&' : '?'}lang=${encodeURIComponent(view)}`;
}
