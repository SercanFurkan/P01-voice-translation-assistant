import { LANGUAGE_CODES, type LanguageCode } from '@p01/shared';

export type FontSize = 'normal' | 'large' | 'xlarge' | 'xxlarge';
export const FONT_SIZES: readonly { id: FontSize; label: string }[] = [
  { id: 'normal', label: 'A' },
  { id: 'large', label: 'A+' },
  { id: 'xlarge', label: 'A++' },
  { id: 'xxlarge', label: 'A+++' },
];

export interface SetupValues {
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  bidirectional: boolean;
  mic: boolean;
  tab: boolean;
}

export interface StoredSettings {
  setup: SetupValues | null;
  fontSize: FontSize;
}

const KEY = 'p01.settings.v1';

const isLanguage = (v: unknown): v is LanguageCode =>
  typeof v === 'string' && (LANGUAGE_CODES as readonly string[]).includes(v);

export function loadSettings(storage: Pick<Storage, 'getItem'> | null = safeStorage()): StoredSettings {
  const fallback: StoredSettings = { setup: null, fontSize: 'normal' };
  if (!storage) return fallback;
  try {
    const raw = storage.getItem(KEY);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw) as Partial<StoredSettings> & { setup?: Partial<SetupValues> | null };
    const s = parsed.setup;
    const setup: SetupValues | null =
      s && isLanguage(s.sourceLanguage) && isLanguage(s.targetLanguage)
        ? {
            sourceLanguage: s.sourceLanguage,
            targetLanguage: s.targetLanguage,
            bidirectional: s.bidirectional !== false,
            mic: s.mic !== false,
            tab: s.tab === true,
          }
        : null;
    const fontSize = FONT_SIZES.some((f) => f.id === parsed.fontSize) ? (parsed.fontSize as FontSize) : 'normal';
    return { setup, fontSize };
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
