import type { LanguageCode } from '@p01/shared';

/** Remembered choices (chrome.storage.local). Applied to the next start, so one click is enough. */
export interface Settings {
  sourceLanguage: LanguageCode;
  targetLanguage: LanguageCode;
  /** Tr <-> En both ways: the server pairs source and target, so the panel just remembers the pair. */
  bidirectional: boolean;
  mic: boolean;
  /** Notice version the user accepted with "start automatically in every meeting"; null = ask. */
  consentVersion: string | null;
  /** Open the meeting's web page (/app/meeting/<id>) in a background tab once the session is live. */
  openAppPage: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  mic: true,
  consentVersion: null,
  openAppPage: true,
};

export const SETTINGS_KEY = 'settings';

interface StorageLike {
  get(keys: string | string[]): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export async function loadSettings(storage: StorageLike): Promise<Settings> {
  const got: Record<string, unknown> = await storage.get(SETTINGS_KEY).catch(() => ({}));
  const raw = got[SETTINGS_KEY];
  if (typeof raw !== 'object' || raw === null) return { ...DEFAULT_SETTINGS };
  const r = raw as Partial<Settings>;
  return {
    sourceLanguage: typeof r.sourceLanguage === 'string' ? r.sourceLanguage : DEFAULT_SETTINGS.sourceLanguage,
    targetLanguage: typeof r.targetLanguage === 'string' ? r.targetLanguage : DEFAULT_SETTINGS.targetLanguage,
    bidirectional: typeof r.bidirectional === 'boolean' ? r.bidirectional : DEFAULT_SETTINGS.bidirectional,
    mic: typeof r.mic === 'boolean' ? r.mic : DEFAULT_SETTINGS.mic,
    consentVersion: typeof r.consentVersion === 'string' ? r.consentVersion : null,
    openAppPage: typeof r.openAppPage === 'boolean' ? r.openAppPage : DEFAULT_SETTINGS.openAppPage,
  };
}

export async function saveSettings(storage: StorageLike, patch: Partial<Settings>): Promise<Settings> {
  const next = { ...(await loadSettings(storage)), ...patch };
  await storage.set({ [SETTINGS_KEY]: next });
  return next;
}
