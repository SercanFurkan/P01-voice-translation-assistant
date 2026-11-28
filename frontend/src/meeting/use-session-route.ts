import { useEffect } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { useMeetingContext } from './meeting-context';

export const SETUP_PATH = '/app/new';
export const meetingPath = (sessionId: string): string => `/app/meeting/${encodeURIComponent(sessionId)}`;

/**
 * While starting, the URL stays on /app/new. Once the server confirmed the session
 * (phase `live`), replace it with the meeting route so the address can be shared or reloaded.
 */
export function useSessionRoute(): void {
  const { state } = useMeetingContext();
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const { phase, sessionId } = state;

  useEffect(() => {
    if (phase === 'live' && sessionId && pathname === SETUP_PATH) {
      navigate(meetingPath(sessionId), { replace: true });
    }
  }, [phase, sessionId, pathname, navigate]);
}
