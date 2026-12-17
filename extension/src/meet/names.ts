import { sanitizeName } from './contract';

/** Labels the platforms show for the local participant, in the UI languages we expect (case-insensitive). */
export const SELF_LABELS = ['you', 'me', 'siz', 'sen', 'ben', 'du', 'tú', 'tu', 'vous', 'voi', 'você', 'voce', 'ty', 'вы', 'ты'] as const;

const SELF_LABEL_SET = new Set<string>(SELF_LABELS);
const SELF_SUFFIX = new RegExp(`\\s*[(\\[]\\s*(?:[^)\\]]*,\\s*)?(?:${SELF_LABELS.join('|')})\\s*[)\\]]\\s*$`, 'iu');

export interface CleanLabel {
  name: string | null;
  /** The whole text is the platform's label for "me". */
  bareLabel: boolean;
  /** The text had a trailing "(You)" / "(Host, me)". */
  selfSuffix: boolean;
}

/** Sanitises a display-name candidate and removes a trailing "(You)"-style marker. Junk rules are the caller's. */
export function cleanLabel(raw: string | null | undefined): CleanLabel {
  let text = sanitizeName(raw);
  if (!text) return { name: null, bareLabel: false, selfSuffix: false };
  const selfSuffix = SELF_SUFFIX.test(text);
  if (selfSuffix) text = text.replace(SELF_SUFFIX, '').trim();
  if (!text) return { name: null, bareLabel: false, selfSuffix };
  return { name: text, bareLabel: SELF_LABEL_SET.has(text.toLowerCase()), selfSuffix };
}

/** Icon-font ligature names and other control labels that show up as "text" next to a tile. */
export const CONTROL_LABELS = new Set(
  [
    'more_vert', 'mic_off', 'mic', 'videocam', 'videocam_off', 'present_to_all', 'devices', 'speaker', 'speakers', 'microphone',
    'camera', 'camera_off', 'share', 'chat', 'participant', 'user', 'mute', 'unmute', 'pin', 'unpin', 'spotlight', 'more',
  ].map((v) => v.replace(/[_\s-]+/g, ' ')),
);

/** A clock reading ("12:04", "1:02:03 elapsed") is never a name. */
export const CLOCK_PREFIX = /^\d{1,2}:\d{2}/;

/** Machine identifiers (`video-stream-2`, `videoTile`, digits only) are not names. */
export const MACHINE_TOKEN = /^(?:[a-z0-9]+(?:[-_][a-z0-9]+)+|[a-z][a-z0-9]*(?:[A-Z][a-z0-9]*)+|\d+)$/;

/** "Leaving...", "Connecting…": a tile in transition shows a status instead of the name. */
export const STATUS_LINE = /(?:\.\.\.|…)$/u;

/** The platform's own placeholders for somebody it cannot name. */
export const PLACEHOLDER_NAMES = new Set([
  'unknown user', 'unknown', 'unknown participant', 'guest', 'guest user', 'anonymous', 'anonymous user', 'participant',
  'unidentified', 'unbekannter benutzer', 'unbekannter teilnehmer', 'gast', 'utilisateur inconnu', 'invité', 'usuario desconocido',
  'invitado', 'utente sconosciuto', 'ospite', 'onbekende gebruiker', 'bilinmeyen kullanıcı', 'misafir', 'bilinmeyen katılımcı',
  'unknown caller', 'phone user',
]);

/** True if `name` can be a person's display name (not a control label, clock, machine token, placeholder or status). */
export function isPlausibleName(name: string): boolean {
  const lower = name.toLowerCase();
  if (CONTROL_LABELS.has(lower.replace(/[_\s-]+/g, ' '))) return false;
  if (CLOCK_PREFIX.test(name)) return false;
  if (MACHINE_TOKEN.test(name)) return false;
  if (PLACEHOLDER_NAMES.has(lower)) return false;
  return true;
}
