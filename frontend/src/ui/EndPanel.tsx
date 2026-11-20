import type { TranscriptDownloads } from '@p01/shared';
import { formatClock, type EndedInfo } from '../state/session-store';
import { endReasonText } from './messages';

export interface DownloadLinksProps {
  downloads: TranscriptDownloads | null;
  /** Visual size. */
  compact?: boolean;
}

export function DownloadLinks({ downloads, compact }: DownloadLinksProps) {
  if (!downloads) return null;
  return (
    <div className={`downloads${compact ? ' downloads--compact' : ''}`}>
      <a className="btn" href={downloads.markdown} download>
        Download transcript (.md)
      </a>
      <a className="btn" href={downloads.text} download>
        Download transcript (.txt)
      </a>
    </div>
  );
}

export interface EndPanelProps {
  ended: EndedInfo | null;
  downloads: TranscriptDownloads | null;
  /** True when the session failed instead of ending normally. */
  failed?: boolean;
  onNewSession: () => void;
}

export function EndPanel({ ended, downloads, failed, onNewSession }: EndPanelProps) {
  const reason = endReasonText(ended?.reason ?? null);
  return (
    <section className="panel end-panel" aria-labelledby="end-title">
      <h2 id="end-title">{failed ? 'The session stopped' : 'Meeting ended'}</h2>
      {ended && (
        <p className="muted">
          {formatClock(ended.durationMs)} long · {ended.segmentCount} {ended.segmentCount === 1 ? 'sentence' : 'sentences'}
        </p>
      )}
      {reason && <p>{reason}</p>}
      <DownloadLinks downloads={downloads} />
      <div className="end-panel__actions">
        <button type="button" className="btn btn--primary" onClick={onNewSession}>
          Start a new session
        </button>
      </div>
    </section>
  );
}
