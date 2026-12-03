import { Fragment, memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import type { LanguageCode, LanguageInfo, TranscriptPartial, TranscriptSegment } from '@p01/shared';
import { Button } from '../../components/Button';
import { GlassPanel } from '../../components/GlassPanel';
import { Icon } from '../../components/Icon';
import { copy } from '../../copy/copy';
import { describeTranslationFailure, languageLabel } from '../../copy/messages';
import {
  canRetryTranslation,
  formatClock,
  type AudioGapMarker,
  type TranslationDraft,
} from '../../state/session-store';
import { SpeakerLabel } from '../../speakers/SpeakerLabel';
import { useSpeakerIndex } from '../../speakers/speakers-context';
import type { ResolvedSpeaker } from '../../speakers/speaker-index';
import './transcript.css';

export interface TranscriptStreamProps {
  segments: readonly TranscriptSegment[];
  partial: TranscriptPartial | null;
  draft: TranslationDraft | null;
  gaps: readonly AudioGapMarker[];
  languages?: readonly LanguageInfo[];
  /** One-way sessions show the language pair in the column headers instead of on every row. */
  session?: { sourceLanguage: LanguageCode; targetLanguage: LanguageCode; bidirectional: boolean } | null;
  /** `finished` is the read-only view after the meeting: no following, no waiting hints. */
  mode?: 'preparing' | 'live' | 'ending' | 'finished';
  size?: 'normal' | 'large';
  onRetryTranslation?: (segmentId: string) => void;
}

/** The reader counts as "at the latest line" within this distance of the bottom. */
export const FOLLOW_THRESHOLD_PX = 48;

function Tag({ code, languages }: { code: LanguageCode | null | undefined; languages?: readonly LanguageInfo[] }) {
  if (code === undefined) return null;
  return (
    <span className="ts-tag">
      <span aria-hidden="true">{code ? code.toUpperCase() : '?'}</span>
      <span className="visually-hidden">{languageLabel(code, languages)}</span>
    </span>
  );
}

function Cell({
  kind,
  code,
  languages,
  hideTag,
  label,
  speaker,
  children,
}: {
  kind: 'original' | 'translation';
  code?: LanguageCode | null;
  languages?: readonly LanguageInfo[];
  hideTag?: boolean;
  label?: string;
  /** Who is speaking (original column only). */
  speaker?: ResolvedSpeaker | null;
  children: ReactNode;
}) {
  return (
    <div className="ts-cell" data-kind={kind}>
      <div className="ts-cell__head">
        {speaker ? <SpeakerLabel speaker={speaker} /> : null}
        <div className="ts-cell__meta">
          <span className="ts-cell__kind">{copy.transcript[kind]}</span>
          {hideTag ? null : <Tag code={code} languages={languages} />}
          {label ? <span className="ts-cell__state">{label}</span> : null}
        </div>
      </div>
      {children}
    </div>
  );
}

function Time({ startMs }: { startMs: number }) {
  return (
    <time className="ts-row__time" dateTime={`PT${startMs / 1000}S`}>
      {formatClock(startMs)}
    </time>
  );
}

function Translation({
  segment,
  languages,
  finished,
  hideTag,
  onRetry,
}: {
  segment: TranscriptSegment;
  languages?: readonly LanguageInfo[];
  finished: boolean;
  hideTag: boolean;
  onRetry?: (id: string) => void;
}) {
  const translation = segment.translation;
  let body: ReactNode;
  let label: string | undefined;

  if (translation?.status === 'skipped') {
    body = <p className="ts-status">{copy.transcript.skipped}</p>;
  } else if (translation?.status === 'failed') {
    const failure = describeTranslationFailure(translation.error);
    body = (
      <div className="ts-status ts-status--failed">
        <p>{failure.text}</p>
        {failure.retryable && canRetryTranslation(segment) && onRetry ? (
          <button type="button" className="ts-retry" onClick={() => onRetry(segment.id)}>
            <Icon name="refresh-cw" size={14} />
            Retry
            <span className="visually-hidden"> translation</span>
          </button>
        ) : null}
      </div>
    );
  } else if (!translation || translation.status === 'pending' || translation.text === null) {
    body = finished ? (
      <p className="ts-status">{copy.transcript.incomplete}</p>
    ) : (
      <p className="ts-status ts-status--pending">
        <Icon name="loader-circle" size={14} className="mn-spinner" />
        <span>{copy.transcript.translating}</span>
      </p>
    );
  } else {
    if (translation.status === 'streaming') label = finished ? copy.transcript.incomplete : copy.transcript.interim;
    body = (
      <p className="ts-text ts-text--translation" lang={translation.language} dir="auto">
        {translation.text}
      </p>
    );
  }

  return (
    <Cell kind="translation" code={translation?.language} languages={languages} hideTag={hideTag} label={label}>
      {body}
    </Cell>
  );
}

/**
 * One finished sentence. Memoised: a new `speakers.update`, a draft or a partial elsewhere in the list
 * does not touch rows whose own segment, speaker and display props are unchanged.
 */
const SegmentRow = memo(function SegmentRow({
  segment,
  speaker,
  languages,
  finished,
  hideSourceTag,
  hideTargetTag,
  onRetry,
}: {
  segment: TranscriptSegment;
  speaker: ResolvedSpeaker | null;
  languages?: readonly LanguageInfo[];
  finished: boolean;
  hideSourceTag: boolean;
  hideTargetTag: boolean;
  onRetry?: (id: string) => void;
}) {
  return (
    <li className="ts-row" data-state="final" data-segment-id={segment.id}>
      <Time startMs={segment.startMs} />
      <Cell kind="original" code={segment.language} languages={languages} hideTag={hideSourceTag} speaker={speaker}>
        <p className="ts-text" lang={segment.language ?? undefined} dir="auto">
          {segment.text}
        </p>
      </Cell>
      <Translation segment={segment} languages={languages} finished={finished} hideTag={hideTargetTag} onRetry={onRetry} />
    </li>
  );
});

function Gap({ gap }: { gap: AudioGapMarker }) {
  const hint = copy.transcript.gapHint(Math.max(1, Math.round(gap.durationMs / 1000)));
  return (
    <li className="ts-gap">
      <div role="separator" aria-label={`${copy.transcript.audioGap}. ${hint}`}>
        <Icon name="triangle-alert" size={16} />
        <span>{hint}</span>
      </div>
    </li>
  );
}

/**
 * The transcript: every sentence with its translation, on a near-opaque surface so subtitles stay
 * readable. The scroll container is the only thing that scrolls and nothing is laid over it, so the
 * last line can never end up behind a control. Following stops when the reader scrolls up.
 */
export function TranscriptStream({
  segments,
  partial,
  draft,
  gaps,
  languages,
  session,
  mode = 'live',
  size = 'normal',
  onRetryTranslation,
}: TranscriptStreamProps) {
  const scroller = useRef<HTMLDivElement>(null);
  const following = useRef(true);
  const [showJump, setShowJump] = useState(false);
  const finished = mode === 'finished';
  const speakers = useSpeakerIndex();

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

  // Follow incoming text only while the reader is at the latest line.
  useLayoutEffect(() => {
    if (!finished && following.current) scrollToEnd();
  }, [finished, segments, partial, draft, gaps, scrollToEnd]);

  // The scroller's height changes when a notice appears or the window resizes: stay pinned if following.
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
    // The jump button disappears at the bottom: hand focus back to the transcript so it is not lost.
    const active = document.activeElement;
    if (atBottom && active instanceof HTMLElement && active.closest('.ts-jump')) element.focus({ preventScroll: true });
    setShowJump(!atBottom);
  }

  function jumpToLatest() {
    following.current = true;
    scroller.current?.focus({ preventScroll: true });
    setShowJump(false);
    scrollToEnd();
  }

  const empty = segments.length === 0 && !partial && gaps.length === 0;
  const emptyTitle = finished
    ? copy.transcript.emptyEnded
    : mode === 'preparing'
      ? copy.transcript.emptyStarting
      : copy.transcript.emptyLive;
  const emptyHint = finished
    ? copy.transcript.emptyEndedHint
    : mode === 'preparing'
      ? copy.transcript.emptyStartingHint
      : copy.transcript.emptyLiveHint;

  const fixedPair = session && !session.bidirectional ? session : null;
  const columnTag = (code: LanguageCode) => <span className="ts-tag">{code.toUpperCase()}</span>;

  return (
    <GlassPanel
      as="section"
      strength="readable"
      className="ts"
      data-size={size}
      data-mode={mode}
      aria-label={finished ? copy.transcript.title : copy.transcript.log}
    >
      <div className="ts-head" aria-hidden="true">
        <span>{copy.transcript.time}</span>
        <span>
          {copy.transcript.original}
          {fixedPair ? columnTag(fixedPair.sourceLanguage) : null}
        </span>
        <span>
          {copy.transcript.translation}
          {fixedPair ? columnTag(fixedPair.targetLanguage) : null}
        </span>
      </div>
      <div
        ref={scroller}
        className="ts-scroll"
        role={finished ? 'region' : 'log'}
        aria-label={finished ? copy.transcript.title : copy.transcript.log}
        aria-live="off"
        tabIndex={0}
        onScroll={onScroll}
      >
        {empty ? (
          <div className="ts-empty">
            <Icon name="languages" size={28} />
            <p className="ts-empty__title">{emptyTitle}</p>
            <p>{emptyHint}</p>
          </div>
        ) : (
          <ol className="ts-list">
            {gapsBySegment.get(null)?.map((gap) => <Gap key={gap.id} gap={gap} />)}
            {segments.map((segment) => (
              <Fragment key={segment.id}>
                <SegmentRow
                  segment={segment}
                  speaker={speakers.resolve(segment.speakerId)}
                  languages={languages}
                  finished={finished}
                  hideSourceTag={fixedPair?.sourceLanguage === segment.language}
                  hideTargetTag={fixedPair !== null && segment.translation?.language === fixedPair.targetLanguage}
                  onRetry={onRetryTranslation}
                />
                {gapsBySegment.get(segment.id)?.map((gap) => <Gap key={gap.id} gap={gap} />)}
              </Fragment>
            ))}
            {partial ? (
              <li className="ts-row" data-state="partial" data-segment-id={partial.segmentId}>
                <Time startMs={partial.startMs} />
                <Cell
                  kind="original"
                  code={partial.language}
                  languages={languages}
                  speaker={speakers.resolve(partial.speakerId)}
                  label={finished ? copy.transcript.incompletePartial : copy.transcript.interim}
                >
                  <p className="ts-text" lang={partial.language ?? undefined} dir="auto">
                    {partial.text}
                  </p>
                </Cell>
                {draft?.segmentId === partial.segmentId ? (
                  <Cell
                    kind="translation"
                    code={draft.language}
                    languages={languages}
                    label={finished ? copy.transcript.incomplete : copy.transcript.interim}
                  >
                    <p className="ts-text ts-text--translation" data-draft="true" lang={draft.language} dir="auto">
                      {draft.text}
                    </p>
                  </Cell>
                ) : (
                  <Cell kind="translation">
                    <p className="ts-status">{finished ? copy.transcript.incomplete : copy.transcript.awaitingSegment}</p>
                  </Cell>
                )}
              </li>
            ) : null}
          </ol>
        )}
      </div>
      {showJump && !finished ? (
        <div className="ts-jump">
          <Button variant="primary" onClick={jumpToLatest}>
            {copy.transcript.jump}
            <Icon name="arrow-down" size={18} />
          </Button>
        </div>
      ) : null}
    </GlassPanel>
  );
}
