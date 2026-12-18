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
  // sendMessage rejected: nothing listens in the tab (the page was open before the extension was installed or updated).
  const [noScript, setNoScript] = useState(false);

  useEffect(() => {
    if (tabId === null) return;
    let alive = true;
    const poll = () => {
      const request: MeetStatusRequest = { type: 'speakers.status.get' };
      chrome.tabs.sendMessage(tabId, request).then(
        (res) => {
          if (!alive) return;
          setStatus((res as MeetStatus | undefined) ?? null);
          setNoScript(res === undefined);
        },
        () => {
          if (!alive) return;
          setStatus(null);
          setNoScript(true);
        },
      );
    };
    poll();
    const timer = setInterval(poll, POLL_STATUS_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [tabId]);

  const line = describeMeetStatus(status, serverAccepts, platform, noScript);
  return (
    <p className={line.hasSignal ? 'meet-line' : 'meet-line meet-line-off'} role="status" aria-live="off">
      {line.text}
    </p>
  );
}
