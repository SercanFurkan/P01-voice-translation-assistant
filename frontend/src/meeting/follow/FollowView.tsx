import { useCallback, useMemo, useRef, useState } from 'react';
import type { Speaker, TranscriptSegment } from '@p01/shared';
import { Icon } from '../../components/Icon';
import { ApiError } from '../../net/api';
import { SpeakersContext } from '../../speakers/speakers-context';
import { buildSpeakerIndex } from '../../speakers/speaker-index';
import { formatClock } from '../../state/session-store';
import { useMeetingContext, useMeetingServices } from '../meeting-context';
import { useTextSize } from '../live/use-live-prefs';
import { TranscriptStream } from '../live/TranscriptStream';
import { usePoll } from './use-poll';
import '../live/live.css';
import './follow.css';

export const SEGMENTS_POLL_MS = 2000;
export const STATUS_POLL_MS = 3000;

export interface FollowViewProps {
  sessionId: string;
  /** The server reports the meeting finished: load and show the notes. */
  onEnded: () => void;
  /** The meeting disappeared (unknown id, or no longer accessible). */
  onGone: () => void;
}

/**
 * A meeting running somewhere else (the browser extension): a read-only live transcript that follows
 * the server's copy. Polls the rows and the session state; the page above swaps to the notes when it ends.
 */
export function FollowView({ sessionId, onEnded, onGone }: FollowViewProps) {
  const { config } = useMeetingContext();
  const { api, speakers: speakersApi } = useMeetingServices();
  const text = useTextSize();
  const [segments, setSegments] = useState<TranscriptSegment[] | null>(null);
  const [speakers, setSpeakers] = useState<Speaker[]>([]);
  const [session, setSession] = useState<{ sourceLanguage: string; targetLanguage: string; bidirectional: boolean } | null>(null);
  const [startedAt, setStartedAt] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);
  const [rowsSupported, setRowsSupported] = useState(true);
  const doneRef = useRef(false);

  const pollSegments = useCallback(async () => {
    try {
      const response = await api.getSegments(sessionId);
      setSegments(response.segments);
      setRowsSupported(true);
      const list = await speakersApi.list(sessionId).catch(() => null);
      if (list) setSpeakers(list);
    } catch (e) {
      // An older server has no rows route: calm waiting state. Other errors keep the rows already shown.
      if (e instanceof ApiError && e.status === 404) setRowsSupported(false);
    }
  }, [api, speakersApi, sessionId]);

  const pollStatus = useCallback(async () => {
    try {
      const info = await api.getSession(sessionId);
      setOffline(false);
      setSession(info.config);
      setStartedAt(info.startedAt);
      if (!doneRef.current && (info.state === 'ended' || info.state === 'failed')) {
        doneRef.current = true;
        onEnded();
      }
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        if (!doneRef.current) {
          doneRef.current = true;
          onGone();
        }
        return;
      }
      if (!(e instanceof ApiError && e.status === 401)) setOffline(true);
    }
  }, [api, sessionId, onEnded, onGone]);

  usePoll(pollSegments, SEGMENTS_POLL_MS);
  usePoll(pollStatus, STATUS_POLL_MS);

  const index = useMemo(() => buildSpeakerIndex(speakers), [speakers]);
  const hasRows = segments !== null && segments.length > 0 && rowsSupported;
  const elapsed = useElapsedSince(startedAt);

  return (
    <div className="live follow">
      <div className="live__top">
        <p className="follow__badge">
          <span className="follow__dot" aria-hidden="true" />
          <span>
            <span className="follow__title">Live in the Minuvo extension</span>
            <span className="follow__sub"> Following read-only. Notes appear here when it ends.</span>
          </span>
        </p>
        <div className="follow__tools">
          {elapsed ? (
            <span className="live__elapsed" aria-label={`Elapsed ${elapsed}`}>
              Live <time>{elapsed}</time>
            </span>
          ) : null}
          <button
            type="button"
            className="controls__button"
            aria-pressed={text.large}
            aria-label="Larger text"
            title="Larger text"
            onClick={text.toggle}
          >
            <span aria-hidden="true" className="controls__aa">
              Aa
            </span>
          </button>
        </div>
      </div>

      {offline ? (
        <p className="follow__offline" role="status">
          <Icon name="wifi-off" size={16} />
          Cannot reach the server. Trying again...
        </p>
      ) : null}

      {hasRows ? (
        <SpeakersContext.Provider value={index}>
          <div className="live__body">
            <TranscriptStream
              segments={segments}
              partial={null}
              draft={null}
              gaps={[]}
              languages={config?.languages}
              session={session as Parameters<typeof TranscriptStream>[0]['session']}
              mode="live"
              size={text.large ? 'large' : 'normal'}
            />
          </div>
        </SpeakersContext.Provider>
      ) : (
        <div className="follow__wait" role="status">
          <Icon name="languages" size={28} />
          <p className="follow__wait-title">
            {rowsSupported ? 'Waiting for the first sentence' : 'Your meeting is running in the extension'}
          </p>
          <p>
            {rowsSupported
              ? 'Sentences and their translations show up here as people speak.'
              : 'The notes will appear here when it ends.'}
          </p>
        </div>
      )}
    </div>
  );
}

function useElapsedSince(startedAt: string | null): string | null {
  const [now, setNow] = useState(() => Date.now());
  usePoll(
    useCallback(async () => setNow(Date.now()), []),
    1000,
  );
  const start = startedAt ? Date.parse(startedAt) : NaN;
  return Number.isNaN(start) ? null : formatClock(Math.max(0, now - start));
}
