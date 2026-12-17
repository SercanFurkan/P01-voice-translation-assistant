import { useEffect, useState } from 'react';
import type { MeetStatus, MeetStatusRequest } from '../meet/contract';
import { describeMeetStatus } from './meet-status';

export const POLL_STATUS_MS = 1_000;

/**
 * "Meet: N katılımcı · konuşan: <ad>" or "Meet sinyali yok". Pulls the status from the tab's content script once a
 * second (no service-worker wake-ups, nothing sent anywhere).
 */
export function MeetIndicator({ tabId, serverAccepts }: { tabId: number | null; serverAccepts: boolean | null }) {
  const [status, setStatus] = useState<MeetStatus | null>(null);

  useEffect(() => {
    if (tabId === null) return;
    let alive = true;
    const poll = () => {
      const request: MeetStatusRequest = { type: 'meet.status.get' };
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

  const line = describeMeetStatus(status, serverAccepts);
  return (
    <p className={line.hasSignal ? 'meet-line' : 'meet-line meet-line-off'} role="status" aria-live="off">
      {line.text}
    </p>
  );
}
