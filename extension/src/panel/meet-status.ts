import type { MeetStatus, MeetingPlatform } from '../meet/contract';

/** A reading older than this means the content script stopped seeing tiles. */
export const STALE_MS = 5_000;

export const PLATFORM_LABEL: Record<MeetingPlatform, string> = { meet: 'Meet', teams: 'Teams', zoom: 'Zoom' };

/** The tab has no Minuvo content script: Chrome does not inject into pages that were already open at install time. */
export const RELOAD_HINT = 'Toplantı sekmesini bir kez yenileyin';

export interface MeetLine {
  text: string;
  /** false = "<Platform> sinyali yok" */
  hasSignal: boolean;
}

/**
 * The one-line indicator in the side panel, so the user can see during the demo that speaker detection works.
 * `platform`: what the tab is (from its URL), used for the label when there is no reading yet. `serverAccepts`: the
 * backend advertises `features.platformSpeakers` (null = not known yet). `scriptMissing`: the tab did not answer (no content script). Names are shown here on this device only; they
 * are not logged anywhere.
 */
export function describeMeetStatus(
  status: MeetStatus | null,
  serverAccepts: boolean | null,
  platform: MeetingPlatform = 'meet',
  scriptMissing = false,
): MeetLine {
  const label = PLATFORM_LABEL[status?.platform ?? platform];
  if (!status && scriptMissing) return { text: `${label} sinyali yok · ${RELOAD_HINT}`, hasSignal: false };
  if (!status || !status.inCall || status.participants === 0 || status.signalAgeMs === null || status.signalAgeMs > STALE_MS) {
    return { text: `${label} sinyali yok`, hasSignal: false };
  }
  const speaking = status.speaking.length > 0 ? status.speaking.slice(0, 2).join(', ') + (status.speaking.length > 2 ? ' +' : '') : '—';
  let text = `${label}: ${status.participants} katılımcı · konuşan: ${speaking}`;
  if (serverAccepts === false) text += ' · sunucu kullanmıyor';
  return { text, hasSignal: true };
}
