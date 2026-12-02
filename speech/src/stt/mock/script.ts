import type { LanguageCode } from '@p01/shared';

export interface ScriptSentence {
  language: LanguageCode;
  text: string;
}

/**
 * Fixed meeting script used by the mock STT. Alternates Turkish and English so that
 * bidirectional translation paths are exercised. Every sentence has >= 8 words so that
 * word-by-word partials are visible.
 */
export const MOCK_SCRIPT: readonly ScriptSentence[] = [
  { language: 'tr', text: 'Herkese günaydın, bugünkü toplantıya hoş geldiniz.' },
  { language: 'en', text: "Thanks, let's start with the status of the release." },
  { language: 'tr', text: 'Test aşaması tamamlandı ve kritik hata kalmadı.' },
  { language: 'en', text: 'Great, then we decided to ship the new version on Friday.' },
  { language: 'tr', text: 'Ahmet cuma gününe kadar kullanıcı dokümantasyonunu güncelleyecek.' },
  { language: 'en', text: 'Maria will send the meeting notes to the whole team tomorrow.' },
];

/** Sentence for a running index (cycles through the script). */
export function scriptSentence(index: number): ScriptSentence {
  const sentence = MOCK_SCRIPT[index % MOCK_SCRIPT.length];
  // MOCK_SCRIPT is a non-empty constant, so this cannot be undefined.
  return sentence as ScriptSentence;
}

/** True speaker of a script sentence: 'A' for two sentences, then 'B' for two, and so on (ARCHITECTURE §17.4). */
export function scriptSpeaker(index: number): 'A' | 'B' {
  return Math.floor(index / 2) % 2 === 0 ? 'A' : 'B';
}
