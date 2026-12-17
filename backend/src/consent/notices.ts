import type { ConsentRecord, LanguageCode, SessionConsentInput } from '@p01/shared';

/**
 * Versioned recording notice (ARCHITECTURE §16). Shown in the extension before the first capture of a meeting and
 * copied to the meeting chat by the user. Changing the text means a new version; old versions stay accepted until
 * they are removed from ACCEPTED_NOTICE_VERSIONS. Legal approval of the wording is arranged by the lead (issue #3).
 */
export const NOTICE_VERSION = '2026-12-17.1';
/** 2026-12-02.1 said "no audio recording is kept"; since the post-meeting speaker pass (§17.13) audio is kept temporarily. */
export const ACCEPTED_NOTICE_VERSIONS: readonly string[] = [NOTICE_VERSION, '2026-12-02.1'];
/**
 * Accepted notice versions that told participants that no audio is kept: a session confirmed with one of them never
 * keeps audio, so it gets no post-meeting speaker pass (ARCHITECTURE §17.13).
 */
export const NO_AUDIO_NOTICE_VERSIONS: readonly string[] = ['2026-12-02.1'];

/** False when the participants were told that no audio is kept. */
export function noticeAllowsTempAudio(noticeVersion: string | null | undefined): boolean {
  return noticeVersion == null || !NO_AUDIO_NOTICE_VERSIONS.includes(noticeVersion);
}

const NOTICES: Partial<Record<LanguageCode, string>> & { en: string } = {
  tr:
    'Bilgilendirme: Bu toplantının sesi Minuvo ile yazıya dökülüyor ve çevriliyor; toplantı sonunda not çıkarılıyor. ' +
    'Konuşmalarınız ve görünen adlarınız bu amaçla işleniyor. Ses, toplantı notları hazırlanana kadar geçici olarak tutulur, sonra silinir. Kabul etmiyorsanız lütfen şimdi belirtin.',
  en:
    'Notice: this meeting is being transcribed and translated with Minuvo, and notes are taken at the end. ' +
    'What you say and your display names are processed for this purpose. Audio is kept temporarily until the meeting notes are ready, then deleted. If you object, please say so now.',
};

export function noticeFor(language: string): { version: string; language: LanguageCode; text: string } {
  const lang = (language in NOTICES ? language : 'en') as LanguageCode;
  return { version: NOTICE_VERSION, language: lang, text: NOTICES[lang] ?? NOTICES.en };
}

const METHODS = new Set(['user_confirmed', 'bot_announced']);
const MAX_CLOCK_SKEW_MS = 24 * 3_600_000;

/** Shape and version check of a client-sent consent. Pure; `now` for tests. */
export function isValidConsent(c: unknown, now: number = Date.now()): c is SessionConsentInput {
  if (typeof c !== 'object' || c === null) return false;
  const v = c as Record<string, unknown>;
  if (typeof v.noticeVersion !== 'string' || !ACCEPTED_NOTICE_VERSIONS.includes(v.noticeVersion)) return false;
  if (typeof v.method !== 'string' || !METHODS.has(v.method)) return false;
  if (typeof v.confirmedAt !== 'string') return false;
  const t = Date.parse(v.confirmedAt);
  return Number.isFinite(t) && Math.abs(now - t) <= MAX_CLOCK_SKEW_MS;
}

export function consentRecord(input: SessionConsentInput, userId: string | null, now: Date = new Date()): ConsentRecord {
  return {
    noticeVersion: input.noticeVersion,
    method: input.method,
    confirmedAt: input.confirmedAt,
    userId,
    recordedAt: now.toISOString(),
  };
}
