import { Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LanguageCode, LanguageInfo, TranscriptPartial, TranscriptSegment } from '@p01/shared';
import { canRetryTranslation, formatClock, type AudioGapMarker, type TranslationDraft } from '../state/session-store';
import { copy } from './copy';
import { Icon } from './Icon';
import { describeTranslationFailure, languageLabel } from './messages';

export interface TranscriptViewProps {
  segments: readonly TranscriptSegment[];
  partial: TranscriptPartial | null;
  draft: TranslationDraft | null;
  gaps: readonly AudioGapMarker[];
  languages?: readonly LanguageInfo[];
  /** When given and not bidirectional, language tags move into the column headers instead of every row. */
  session?: { sourceLanguage: LanguageCode; targetLanguage: LanguageCode; bidirectional: boolean } | null;
  mode?: 'preparing' | 'live' | 'ending' | 'finished';
  onRetryTranslation?: (segmentId: string) => void;
}

const FOLLOW_THRESHOLD_PX = 48;

function SegmentColumn({ kind, code, languages, state, hideTag, children }: {
  kind: 'original' | 'translation';
  code?: LanguageCode | null;
  hideTag?: boolean;
  languages?: readonly LanguageInfo[];
  state?: string;
  children: ReactNode;
}) {
  return (
    <div className={`segment__cell segment__cell--${kind}`}>
      <div className="segment__details">
        <span className="segment__mobile-label">{copy.transcript[kind]}</span>
        {code !== undefined && !hideTag && (
          <span className="lang-tag" title={languageLabel(code, languages)}>
            <span aria-hidden="true">{code ? code.toUpperCase() : '?'}</span>
            <span className="visually-hidden">{languageLabel(code, languages)}</span>
          </span>
        )}
        {state && <span className="segment__draft-label">{state}</span>}
      </div>
      {children}
    </div>
  );
}

function SegmentTime({ startMs }: { startMs: number }) {
  return <time className="segment__time" dateTime={`PT${startMs / 1000}S`}>{formatClock(startMs)}</time>;
}

function Translation({ segment, languages, finished, hideTag, onRetry }: {
  hideTag?: boolean;
  segment: TranscriptSegment;
  finished: boolean;
  languages?: readonly LanguageInfo[];
  onRetry?: (id: string) => void;
}) {
  const translation = segment.translation;
  let message: ReactNode;
  let state: string | undefined;

  if (translation?.status === 'skipped') {
    message = <p className="translation translation--status">{copy.transcript.skipped}</p>;
  } else if (translation?.status === 'failed') {
    const failure = describeTranslationFailure(translation.error);
    message = (
      <div className="translation translation--status translation--failed">
        <p>{failure.text}</p>
        {failure.retryable && canRetryTranslation(segment) && onRetry && (
          <button type="button" className="link-btn" onClick={() => onRetry(segment.id)}>{copy.actions.retry}</button>
        )}
      </div>
    );
  } else if (!translation || translation.status === 'pending' || translation.text === null) {
    message = finished ? (
      <p className="translation translation--status">{copy.transcript.incomplete}</p>
    ) : (
      <p className="translation translation--status translation--pending">
        <span className="spinner" aria-hidden="true" />
        <span>{copy.transcript.translating}</span>
      </p>
    );
  } else {
    if (translation.status === 'streaming') state = finished ? copy.transcript.incomplete : copy.transcript.interim;
    message = <p className="translation" lang={translation.language} dir="auto">{translation.text}</p>;
  }

  return (
    <SegmentColumn kind="translation" code={translation?.language} languages={languages} state={state} hideTag={hideTag}>
      {message}
    </SegmentColumn>
  );
}

function Gap({ gap }: { gap: AudioGapMarker }) {
  const hint = copy.transcript.gapHint(Math.max(1, Math.round(gap.durationMs / 1000)));
  return (
    <li className="gap">
      <div role="separator" aria-label={`${copy.transcript.audioGap}. ${hint}`}>
        <Icon name="warning" />
        <span>{hint}</span>
      </div>
    </li>
  );
}

export function TranscriptView({
  segments,
  partial,
  draft,
  gaps,
  languages,
  session,
  mode = 'live',
  onRetryTranslation,
}: TranscriptViewProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const jumpButton = useRef<HTMLButtonElement>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const finished = mode === 'finished';

  const gapsBySegment = useMemo(() => {
    const bySegment = new Map<string | null, AudioGapMarker[]>();
    for (const gap of gaps) {
      const entries = bySegment.get(gap.afterSegmentId);
      if (entries) entries.push(gap);
      else bySegment.set(gap.afterSegmentId, [gap]);
    }
    return bySegment;
  }, [gaps]);

  const scrollToEnd = useCallback(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, []);

  useLayoutEffect(() => {
    if (finished && scroller.current) scroller.current.scrollTop = 0;
  }, [finished]);

  // Follow incoming text only while the reader is at the latest segment.
  useLayoutEffect(() => {
    if (!finished && following.current) scrollToEnd();
  }, [finished, segments, partial, draft, gaps, scrollToEnd]);

  // The scroller's height follows the space left below the heading and banners; when that changes
  // (a banner appears or is dismissed, the viewport rotates) keep the newest line pinned to the end.
  useEffect(() => {
    const element = scroller.current;
    if (finished || !element || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => {
      if (following.current) scrollToEnd();
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [finished, scrollToEnd]);

  function onScroll() {
    const element = scroller.current;
    if (!element || finished) return;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight <= FOLLOW_THRESHOLD_PX;
    following.current = atBottom;
    if (atBottom && jumpButton.current === document.activeElement) element.focus({ preventScroll: true });
    setShowJump(!atBottom);
  }

  function jumpToLive() {
    following.current = true;
    scroller.current?.focus({ preventScroll: true });
    setShowJump(false);
    scrollToEnd();
  }

  const empty = segments.length === 0 && !partial && gaps.length === 0;
  const emptyTitle = finished
    ? copy.transcript.emptyEnded
    : mode === 'preparing' ? copy.transcript.emptyStarting : copy.transcript.emptyLive;
  const emptyHint = finished
    ? copy.transcript.emptyEndedHint
    : mode === 'preparing' ? copy.transcript.emptyStartingHint : copy.transcript.emptyLiveHint;

  const fixedColumns = session && !session.bidirectional ? session : null;
  const tag = (code: LanguageCode) => (
    <span className="lang-tag">
      <span aria-hidden="true">{code.toUpperCase()}</span>
    </span>
  );

  return (
    <div className={`transcript-wrap${finished ? ' transcript-wrap--finished' : ''}`}>
      <div
        ref={scroller}
        className="transcript"
        role={finished ? 'region' : 'log'}
        aria-label={finished ? copy.transcript.title : copy.transcript.log}
        aria-live="off"
        tabIndex={0}
        onScroll={onScroll}
      >
        <div className="transcript__columns" aria-hidden="true">
          <span>{copy.transcript.time}</span>
          <span>{copy.transcript.original}{fixedColumns && tag(fixedColumns.sourceLanguage)}</span>
          <span>{copy.transcript.translation}{fixedColumns && tag(fixedColumns.targetLanguage)}</span>
        </div>
        {empty ? (
          <div className="transcript__empty">
            <span className="transcript__empty-icon"><Icon name="wave" /></span>
            <p><strong>{emptyTitle}</strong></p>
            <p>{emptyHint}</p>
          </div>
        ) : (
          <ol className="segments">
            {gapsBySegment.get(null)?.map((gap) => <Gap key={gap.id} gap={gap} />)}
            {segments.map((segment) => (
              <Fragment key={segment.id}>
                <li className="segment" data-segment-id={segment.id}>
                  <SegmentTime startMs={segment.startMs} />
                  <SegmentColumn kind="original" code={segment.language} languages={languages} hideTag={fixedColumns?.sourceLanguage === segment.language}>
                    <p className="original" lang={segment.language ?? undefined} dir="auto">{segment.text}</p>
                  </SegmentColumn>
                  <Translation
                    segment={segment}
                    languages={languages}
                    finished={finished}
                    hideTag={fixedColumns !== null && segment.translation?.language === fixedColumns.targetLanguage}
                    onRetry={onRetryTranslation}
                  />
                </li>
                {gapsBySegment.get(segment.id)?.map((gap) => <Gap key={gap.id} gap={gap} />)}
              </Fragment>
            ))}
            {partial && (
              <li className="segment segment--partial" data-segment-id={partial.segmentId}>
                <SegmentTime startMs={partial.startMs} />
                <SegmentColumn kind="original" code={partial.language} languages={languages} state={finished ? copy.transcript.incompletePartial : copy.transcript.interim}>
                  <p className="original" lang={partial.language ?? undefined} dir="auto">{partial.text}</p>
                </SegmentColumn>
                {draft?.segmentId === partial.segmentId ? (
                  <SegmentColumn kind="translation" code={draft.language} languages={languages} state={finished ? copy.transcript.incomplete : copy.transcript.interim}>
                    <p className="translation translation--draft" lang={draft.language} dir="auto">{draft.text}<span className="draft-caret" aria-hidden="true" /></p>
                  </SegmentColumn>
                ) : (
                  <SegmentColumn kind="translation">
                    <p className="translation translation--status">{finished ? copy.transcript.incomplete : copy.transcript.awaitingSegment}</p>
                  </SegmentColumn>
                )}
              </li>
            )}
          </ol>
        )}
      </div>
      {showJump && !finished && (
        <button ref={jumpButton} type="button" className="btn btn--primary jump-live" onClick={jumpToLive}>
          {copy.transcript.jump}<Icon name="down" />
        </button>
      )}
    </div>
  );
}
