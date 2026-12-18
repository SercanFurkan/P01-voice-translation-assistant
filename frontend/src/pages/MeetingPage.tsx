import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';
import { Button } from '../components/Button';
import { GlassPanel } from '../components/GlassPanel';
import { Icon, type IconName } from '../components/Icon';
import { EndedView } from '../meeting/ended/EndedView';
import { FollowView } from '../meeting/follow/FollowView';
import { LiveView } from '../meeting/live/LiveView';
import { ButtonLink } from '../meeting/button-link';
import { useMeetingContext } from '../meeting/meeting-context';
import { meetingPath } from '../meeting/use-session-route';
import './meeting-page.css';

type Opening = 'loading' | 'following' | 'not-live' | 'not-found' | 'error';

function StateCard({
  icon,
  title,
  children,
  role,
}: {
  icon: IconName;
  title: string;
  children: ReactNode;
  role?: 'alert' | 'status';
}) {
  return (
    <div className="meeting-state">
      <GlassPanel strength="strong" className="meeting-state__card" role={role}>
        <span className="meeting-state__icon" aria-hidden="true">
          <Icon name={icon} size={28} />
        </span>
        <h1 className="meeting-state__title">{title}</h1>
        {children}
      </GlassPanel>
    </div>
  );
}

/**
 * /app/meeting/:sessionId. A meeting this browser is running shows the live screen, then the notes.
 * Opened any other way (reload, pasted link) the session is looked up on the server: an ended
 * meeting shows its notes, a still-running one (the extension's) is followed read-only until it ends, an unknown id is "not found".
 */
export default function MeetingPage() {
  const { sessionId = '' } = useParams();
  const meeting = useMeetingContext();
  const { state, loadEnded } = meeting;
  const own = state.sessionId === sessionId && state.phase !== 'idle' && state.phase !== 'starting';
  const [opening, setOpening] = useState<Opening>('loading');
  const [attempt, setAttempt] = useState(0);
  const busyRef = useRef(false);
  busyRef.current = state.phase === 'live' || state.phase === 'starting' || state.phase === 'ending';

  useEffect(() => {
    if (own || !sessionId) return;
    let cancelled = false;
    setOpening('loading');
    loadEnded(sessionId)
      .then((result) => {
        if (cancelled) return;
        // 'ended' fills the in-memory state, which flips `own`; nothing else to show.
        if (result === 'ended') return;
        if (result === 'not-found') setOpening('not-found');
        // This tab is busy with its own meeting: following another one would be confusing.
        else setOpening(busyRef.current ? 'not-live' : 'following');
      })
      .catch(() => {
        if (!cancelled) setOpening('error');
      });
    return () => {
      cancelled = true;
    };
    // `own` is deliberately not a dependency: once loaded, the effect must not run again.
  }, [sessionId, attempt, loadEnded]);

  const retry = useCallback(() => setAttempt((n) => n + 1), []);
  const gone = useCallback(() => setOpening('not-found'), []);

  if (own) {
    return state.phase === 'live' || state.phase === 'ending' ? <LiveView /> : <EndedView />;
  }

  const running =
    state.sessionId && (state.phase === 'live' || state.phase === 'ending') ? meetingPath(state.sessionId) : null;

  switch (opening) {
    case 'loading':
      return (
        <div className="meeting-state" role="status">
          <p className="meeting-state__loading">
            <Icon name="loader-circle" size={20} className="mn-spinner" />
            Opening your meeting
          </p>
        </div>
      );
    case 'following':
      return <FollowView sessionId={sessionId} onEnded={retry} onGone={gone} />;
    case 'not-live':
      return (
        <StateCard icon="clock" title="This meeting is no longer live">
          <p>A live meeting can't be picked up again after the page was reloaded or the link was opened elsewhere.</p>
          <div className="meeting-state__actions">
            {running ? (
              <ButtonLink to={running} variant="primary">
                Return to your meeting
              </ButtonLink>
            ) : (
              <ButtonLink to="/app/new" variant="primary">
                New meeting
              </ButtonLink>
            )}
            <ButtonLink to="/app" variant="secondary">
              Back to home
            </ButtonLink>
          </div>
        </StateCard>
      );
    case 'not-found':
      return (
        <StateCard icon="circle-alert" title="Meeting not found">
          <p>This link may be old or mistyped. Meetings are only kept for a limited time.</p>
          <div className="meeting-state__actions">
            <ButtonLink to="/app" variant="primary">
              Back to home
            </ButtonLink>
          </div>
        </StateCard>
      );
    case 'error':
      return (
        <StateCard icon="wifi-off" title="Could not open the meeting" role="alert">
          <p>Check that the app server is running and your connection is working, then try again.</p>
          <div className="meeting-state__actions">
            <Button variant="primary" onClick={retry}>
              Try again
            </Button>
            <ButtonLink to="/app" variant="secondary">
              Back to home
            </ButtonLink>
          </div>
        </StateCard>
      );
  }
}
