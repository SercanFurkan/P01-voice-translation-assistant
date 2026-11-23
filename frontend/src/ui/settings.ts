import { LANGUAGE_CODES, type LanguageCode } from '@p01/shared';
import type { NotesLanguageChoice } from '../state/notes-language';

export interface SetupValues {
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  bidirectional: boolean;
  mic: boolean;
  tab: boolean;
  /** null = default rule (ARCHITECTURE §12.3). */
  notesLanguage: NotesLanguageChoice;
}

export interface StoredSettings {
  setup: SetupValues | null;
}

const KEY = 'p01.settings.v1';

const isLanguage = (v: unknown): v is LanguageCode =>
  typeof v === 'string' && (LANGUAGE_CODES as readonly string[]).includes(v);

export function loadSettings(storage: Pick<Storage, 'getItem'> | null = safeStorage()): StoredSettings {
  const fallback: StoredSettings = { setup: null };
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as { setup?: Partial<SetupValues> | null };
    const s = parsed.setup;
    const setup: SetupValues | null =
      s && isLanguage(s.sourceLanguage) && isLanguage(s.targetLanguage)
        ? {
            sourceLanguage: s.sourceLanguage,
            targetLanguage: s.targetLanguage,
            bidirectional: s.bidirectional !== false,
            mic: s.mic !== false,
            tab: s.tab === true,
            notesLanguage: s.notesLanguage === 'both' || isLanguage(s.notesLanguage) ? s.notesLanguage : null,
          }
        : null;
    // Unknown legacy keys (such as the removed `fontSize`) are ignored.
    return { setup };
  } catch {
    return fallback;
  }
}

export function saveSettings(
  settings: StoredSettings,
  storage: Pick<Storage, 'setItem'> | null = safeStorage(),
): void {
  try {
    storage?.setItem(KEY, JSON.stringify(settings));
  } catch {
    /* private mode / quota: settings are a convenience only */
  }
}

function safeStorage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const PANEL_KEY = 'p01.liveNotesPanel';

/** Live notes side panel visibility on wide screens (default: shown). */
export function loadLiveNotesPanel(storage: Pick<Storage, 'getItem'> | null = safeStorage()): boolean {
  try {
    return storage?.getItem(PANEL_KEY) !== 'off';
  } catch {
    return true;
  }
}

export function saveLiveNotesPanel(open: boolean, storage: Pick<Storage, 'setItem'> | null = safeStorage()): void {
  try {
    storage?.setItem(PANEL_KEY, open ? 'on' : 'off');
  } catch {
    /* convenience only */
  }
}
