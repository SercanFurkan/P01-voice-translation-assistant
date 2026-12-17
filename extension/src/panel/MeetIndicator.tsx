import { useEffect, useState } from 'react';
import type { MeetStatus, MeetStatusRequest, MeetingPlatform } from '../meet/contract';
import { describeMeetStatus } from './meet-status';

export const POLL_STATUS_MS = 1_000;

/**
 * "<Platform>: N katılımcı · konuşan: <ad>" or "<Platform> sinyali yok". Pulls the status from the tab's content script once a
 * second (no service-worker wake-ups, nothing sent anywhere).
 */
export function MeetIndicator({ tabId, serverAccepts, platform }: { tabId: number | null; serverAccepts: boolean | null; platform: MeetingPlatform }) {
  const [status, setStatus] = useState<MeetStatus | null>(null);

  useEffect(() => {
    if (tabId === null) return;
    let alive = true;
    const poll = () => {
      const request: MeetStatusRequest = { type: 'speakers.status.get' };
      chrome.tabs.sendMessage(tabId, request).then(
        (res) => alive && setStatus((res as MeetStatus | undefined) ?? null),
        () => alive && setStatus(null), // no content script in this tab
      );
    };
    poll();
    const timer = setInterval(poll, POLL_STATUS_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [tabId]);

  const line = describeMeetStatus(status, serverAccepts, platform);
  return (
    <p className={line.hasSignal ? 'meet-line' : 'meet-line meet-line-off'} role="status" aria-live="off">
      {line.text}
    </p>
  );
}
