import { Link } from 'react-router';
import type { SearchHit } from '@p01/shared';
import { copy, languageNames } from '../copy/copy';
import { meetingPath } from '../meeting/use-session-route';
import { formatOffset, formatStarted } from './format';
import { splitSnippet } from './highlight';

/** `?segment=` (and `t=` ms) are read by the ended meeting view to scroll to that sentence. */
export function hitPath(hit: SearchHit): string {
  const base = meetingPath(hit.sessionId);
  if (!hit.segmentId) return base;
  const at = hit.startMs !== null ? `&t=${Math.max(0, Math.floor(hit.startMs))}` : '';
  return `${base}?segment=${encodeURIComponent(hit.segmentId)}${at}`;
}

export function SearchHitItem({ hit }: { hit: SearchHit }) {
  const title = hit.sessionTitle ?? copy.meetings.untitled;
  // Plain text only: the server's ranges select what to wrap in <mark>, nothing is ever parsed as HTML.
  const parts = splitSnippet(hit.snippet, hit.highlights);
  return (
    <li className="meetings-hit">
      <Link to={hitPath(hit)} className="meetings-hit__link">
        <span className="meetings-hit__head">
          <span className="meetings-hit__title">{title}</span>
          <span className="meetings-hit__kind">{copy.meetings.hitKind[hit.kind]}</span>
        </span>
        <span className="meetings-hit__meta">
          <time dateTime={hit.sessionStartedAt}>{formatStarted(hit.sessionStartedAt)}</time>
          {hit.startMs !== null ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{copy.meetings.hitAt(formatOffset(hit.startMs))}</span>
            </>
          ) : null}
          {hit.language ? (
            <>
              <span aria-hidden="true">·</span>
              <span>{languageNames[hit.language]}</span>
            </>
          ) : null}
        </span>
        <q className="meetings-hit__snippet" lang={hit.language ?? undefined} dir="auto">
          {parts.map((part, i) => (part.mark ? <mark key={i}>{part.text}</mark> : part.text))}
        </q>
      </Link>
    </li>
  );
}
