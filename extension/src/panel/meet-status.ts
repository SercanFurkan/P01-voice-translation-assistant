import type { MeetStatus } from '../meet/contract';

/** A reading older than this means the content script stopped seeing tiles. */
export const STALE_MS = 5_000;

export interface MeetLine {
  text: string;
  /** false = "Meet sinyali yok" */
  hasSignal: boolean;
}

/**
 * The one-line indicator in the side panel, so the user can see during the demo that Meet detection works.
 * `serverAccepts`: the backend advertises `features.platformSpeakers` (null = not known yet). Names are shown here on
 * this device only; they are not logged anywhere.
 */
export function describeMeetStatus(status: MeetStatus | null, serverAccepts: boolean | null): MeetLine {
  if (!status || !status.inCall || status.participants === 0 || status.signalAgeMs === null || status.signalAgeMs > STALE_MS) {
    return { text: 'Meet sinyali yok', hasSignal: false };
  }
  const speaking = status.speaking.length > 0 ? status.speaking.slice(0, 2).join(', ') + (status.speaking.length > 2 ? ' +' : '') : '—';
  let text = `Meet: ${status.participants} katılımcı · konuşan: ${speaking}`;
  if (serverAccepts === false) text += ' · sunucu kullanmıyor';
  return { text, hasSignal: true };
}
