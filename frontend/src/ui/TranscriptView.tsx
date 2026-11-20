import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import type { LanguageInfo, TranscriptPartial, TranscriptSegment } from '@p01/shared';
import { canRetryTranslation, formatClock, type AudioGapMarker, type TranslationDraft } from '../state/session-store';
import { describeTranslationFailure, languageLabel } from './messages';

export interface TranscriptViewProps {
  segments: readonly TranscriptSegment[];
  partial: TranscriptPartial | null;
  draft: TranslationDraft | null;
  gaps: readonly AudioGapMarker[];
  languages?: readonly LanguageInfo[];
  onRetryTranslation?: (segmentId: string) => void;
  /** Shown when there is nothing to display yet. */
  emptyHint?: string;
}

/** Distance (px) from the bottom within which the view keeps following new text. */
const FOLLOW_THRESHOLD_PX = 48;

function LangTag({ code, languages }: { code: string | null; languages?: readonly LanguageInfo[] }) {
  return (
    <span className="lang-tag" title={languageLabel(code as never, languages)}>
      {code ? code.toUpperCase() : '??'}
    </span>
  );
}

function Translation({
  segment,
  languages,
  onRetry,
}: {
  segment: TranscriptSegment;
  languages?: readonly LanguageInfo[];
  onRetry?: (id: string) => void;
}) {
  const t = segment.translation;
  if (!t || t.status === 'skipped') return null;
  const lang = t.language;
  if (t.status === 'failed') {
    const failure = describeTranslationFailure(t.error);
    return (
      <p className="translation translation--failed">
        <LangTag code={lang} languages={languages} />
        <span className="muted">{failure.text}</span>
        {failure.retryable && canRetryTranslation(segment) && onRetry && (
          <button type="button" className="link-btn" onClick={() => onRetry(segment.id)}>
            Retry
          </button>
        )}
      </p>
    );
  }
  if (t.status === 'pending' || t.text === null) {
    return (
      <p className="translation translation--pending" aria-label="Translating">
        <LangTag code={lang} languages={languages} />
        <span className="dots" aria-hidden="true">
          <i />
          <i />
          <i />
        </span>
      </p>
    );
  }
  return (
    <p className={`translation${t.status === 'streaming' ? ' translation--streaming' : ''}`} lang={lang}>
      <LangTag code={lang} languages={languages} />
      <span>{t.text}</span>
    </p>
  );
}

export function TranscriptView({
  segments,
  partial,
  draft,
  gaps,
  languages,
  onRetryTranslation,
  emptyHint = 'Listening… the first sentences will appear here.',
}: TranscriptViewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);

  const scrollToEnd = useCallback(() => {
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, []);

  const onScroll = () => {
    const el = scroller.current;
    if (!el) return;
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight <= FOLLOW_THRESHOLD_PX;
    following.current = atBottom;
    setShowJump(!atBottom);
  };

  // Follow live text unless the reader scrolled up.
  useLayoutEffect(() => {
    if (following.current) scrollToEnd();
  }, [segments, partial, draft, gaps, scrollToEnd]);

  const jumpToLive = () => {
    following.current = true;
    setShowJump(false);
    scrollToEnd();
  };

  const gapsAfter = (id: string | null) => gaps.filter((g) => g.afterSegmentId === id);
  const renderGap = (g: AudioGapMarker) => (
    <li key={g.id} className="gap" role="separator" aria-label="Audio gap">
      <span>
        ⏸ Audio gap (about {Math.max(1, Math.round(g.durationMs / 1000))} s). Some speech may be missing.
      </span>
    </li>
  );

  const empty = segments.length === 0 && !partial && gaps.length === 0;

  return (
    <div className="transcript-wrap">
      <div
        ref={scroller}
        className="transcript"
        role="log"
        aria-label="Live transcript"
        aria-live="off"
        tabIndex={0}
        onScroll={onScroll}
      >
        {empty ? (
          <p className="muted transcript__empty">{emptyHint}</p>
        ) : (
          <ol className="segments">
            {gapsAfter(null).map(renderGap)}
            {segments.map((seg) => (
              <li key={seg.id} className="segment" data-segment-id={seg.id}>
                <div className="segment__meta">
                  <time>{formatClock(seg.startMs)}</time>
                  <LangTag code={seg.language} languages={languages} />
                </div>
                <p className="original" lang={seg.language ?? undefined}>
                  {seg.text}
                </p>
                <Translation segment={seg} languages={languages} onRetry={onRetryTranslation} />
                {gapsAfter(seg.id).map(renderGap)}
              </li>
            ))}
            {partial && (
              <li className="segment segment--partial" data-segment-id={partial.segmentId}>
                <div className="segment__meta">
                  <time>{formatClock(partial.startMs)}</time>
                  <LangTag code={partial.language} languages={languages} />
                </div>
                <p className="original" lang={partial.language ?? undefined}>
                  {partial.text}
                </p>
                {draft && draft.segmentId === partial.segmentId && (
                  <p className="translation translation--draft" lang={draft.language}>
                    <LangTag code={draft.language} languages={languages} />
                    <span>{draft.text}</span>
                  </p>
                )}
              </li>
            )}
          </ol>
        )}
      </div>
      {showJump && (
        <button type="button" className="btn btn--primary jump-live" onClick={jumpToLive}>
          Jump to live ↓
        </button>
      )}
    </div>
  );
}
