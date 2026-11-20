import type { Ref } from 'react';
import type { TranscriptDownloads } from '@p01/shared';
import { formatClock, type EndedInfo } from '../state/session-store';
import { copy } from './copy';
import { Icon } from './Icon';
import { endReasonText } from './messages';

export interface DownloadLinksProps {
  downloads: TranscriptDownloads | null;
  compact?: boolean;
}

export function DownloadLinks({ downloads, compact }: DownloadLinksProps) {
  if (!downloads) return null;
  return (
    <div className={`downloads${compact ? ' downloads--compact' : ''}`} role="group" aria-label={copy.end.downloads}>
      <a className="btn" href={downloads.markdown} download aria-label={copy.end.transcriptMarkdown}>
        <Icon name="download" />
        {compact ? '.md' : copy.end.transcriptMarkdown}
      </a>
      <a className="btn" href={downloads.text} download aria-label={copy.end.transcriptText}>
        <Icon name="download" />
        {compact ? '.txt' : copy.end.transcriptText}
      </a>
    </div>
  );
}

export interface EndPanelProps {
  ended: EndedInfo | null;
  downloads: TranscriptDownloads | null;
  failed?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  onNewSession: () => void;
}

export function EndPanel({ ended, downloads, failed, headingRef, onNewSession }: EndPanelProps) {
  const reason = endReasonText(ended?.reason ?? null);
  return (
    <section className="end-panel" aria-labelledby="end-title">
      <div className="end-panel__heading">
        <span className={`end-panel__icon${failed ? ' end-panel__icon--failed' : ''}`}><Icon name={failed ? 'warning' : 'check'} /></span>
        <div>
          <h1 id="end-title" ref={headingRef} tabIndex={-1}>{failed ? copy.end.failed : copy.end.title}</h1>
          {reason && <p className="hint">{reason}</p>}
        </div>
      </div>
      {ended && (
        <dl className="end-panel__stats">
          <div><dt>{copy.end.duration}</dt><dd>{formatClock(ended.durationMs)}</dd></div>
          <div><dt>{copy.end.segmentCount}</dt><dd>{ended.segmentCount}</dd></div>
        </dl>
      )}
      <div className="end-panel__actions">
        <DownloadLinks downloads={downloads} />
        <button type="button" className="btn btn--primary" onClick={onNewSession}>
          {copy.actions['new-session']}<Icon name="right" />
        </button>
      </div>
    </section>
  );
}
