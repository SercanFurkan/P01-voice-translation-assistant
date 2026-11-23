import type { ReactNode, Ref } from 'react';
import type { TranscriptDownloads } from '@p01/shared';
import { formatClock, type EndedInfo } from '../state/session-store';
import { copy } from './copy';
import { Icon } from './Icon';
import { endReasonText } from './messages';

export interface DownloadLinksProps {
  downloads: TranscriptDownloads | null;
  /** Notes .md URL for the current view, when the notes can be downloaded. */
  notesUrl?: string | null;
}

/** Full-size download buttons (ended screen). During the session the dock uses DownloadMenu instead. */
export function DownloadLinks({ downloads, notesUrl }: DownloadLinksProps) {
  if (!downloads) return null;
  return (
    <div className="downloads" role="group" aria-label={copy.end.downloads}>
      {notesUrl && (
        <a className="btn" href={notesUrl} download>
          <Icon name="download" />{copy.end.notesMarkdown}
        </a>
      )}
      <a className="btn" href={downloads.markdown} download aria-label={copy.end.transcriptMarkdown}>
        <Icon name="download" />{copy.end.transcriptMd}
      </a>
      <a className="btn" href={downloads.text} download aria-label={copy.end.transcriptText}>
        <Icon name="download" />{copy.end.transcriptTxt}
      </a>
    </div>
  );
}

export interface EndHeadingProps {
  ended: EndedInfo | null;
  failed?: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
}

export function EndHeading({ ended, failed, headingRef }: EndHeadingProps) {
  const reason = endReasonText(ended?.reason ?? null);
  return (
    <div className="end-heading">
      <span className={`end-heading__icon${failed ? ' end-heading__icon--failed' : ''}`}>
        <Icon name={failed ? 'warning' : 'check'} />
      </span>
      <div>
        <h1 id="end-title" ref={headingRef} tabIndex={-1}>{failed ? copy.end.failed : copy.end.title}</h1>
        {reason && <p className="hint">{reason}</p>}
      </div>
    </div>
  );
}

export interface EndAsideProps {
  ended: EndedInfo | null;
  downloads: TranscriptDownloads | null;
  notesUrl?: string | null;
  /** Notes language switch, rendered between the stats and the downloads. */
  notesSwitch?: ReactNode;
  onNewSession: () => void;
}

export function EndAside({ ended, downloads, notesUrl, notesSwitch, onNewSession }: EndAsideProps) {
  return (
    <aside className="end-aside" aria-label={copy.end.downloadsTitle}>
      {ended && (
        <dl className="end-aside__stats">
          <div><dt>{copy.end.duration}</dt><dd>{formatClock(ended.durationMs)}</dd></div>
          <div><dt>{copy.end.segmentCount}</dt><dd>{ended.segmentCount}</dd></div>
        </dl>
      )}
      {notesSwitch}
      <DownloadLinks downloads={downloads} notesUrl={notesUrl} />
      <button type="button" className="btn btn--primary" onClick={onNewSession}>
        {copy.actions['new-session']}<Icon name="right" />
      </button>
    </aside>
  );
}
