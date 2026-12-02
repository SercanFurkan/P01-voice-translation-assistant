import { useCallback, useEffect, useRef } from 'react';
import { useBlocker } from 'react-router';
import { useMeetingContext } from './meeting-context';
import { meetingPath } from './use-session-route';

export interface LeaveGuard {
  /** A navigation is waiting for the user's answer. */
  blocked: boolean;
  /** End the meeting and continue to the blocked destination. */
  confirm(): void;
  /** Stay where you are. */
  cancel(): void;
}

/**
 * In-app navigation away from a running meeting asks first ("End the meeting?").
 * Closing the tab is covered by a `beforeunload` prompt. Moving to the meeting's own route
 * (the setup to meeting redirect) is never blocked.
 */
export function useLeaveGuard(): LeaveGuard {
  const meeting = useMeetingContext();
  const { phase, sessionId } = meeting.state;
  const running = phase === 'live' || phase === 'starting' || phase === 'ending';
  const ownRoute = sessionId ? meetingPath(sessionId) : null;

  // Read through a ref: the setup-to-meeting redirect runs in an effect of the same commit that
  // made the session live, before the blocker would see freshly rendered values.
  const latest = useRef({ running, ownRoute });
  latest.current = { running, ownRoute };

  const blocker = useBlocker(
    useCallback(
      ({ currentLocation, nextLocation }: { currentLocation: { pathname: string }; nextLocation: { pathname: string } }) =>
        latest.current.running &&
        nextLocation.pathname !== currentLocation.pathname &&
        nextLocation.pathname !== latest.current.ownRoute,
      [],
    ),
  );

  useEffect(() => {
    if (!running) return;
    const handler = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', handler);
    return () => window.removeEventListener('beforeunload', handler);
  }, [running]);

  const { stop } = meeting;
  const confirm = useCallback(() => {
    if (blocker.state !== 'blocked') return;
    stop();
    blocker.proceed();
  }, [blocker, stop]);

  const cancel = useCallback(() => {
    if (blocker.state === 'blocked') blocker.reset();
  }, [blocker]);

  return { blocked: blocker.state === 'blocked', confirm, cancel };
}
