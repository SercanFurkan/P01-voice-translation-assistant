import { useEffect, useMemo, useRef } from 'react';
import type { PanelRow } from './reducer';
import { resolveSpeaker, type SpeakerViewMap } from './speakers';
import { TranscriptRow } from './TranscriptRow';

/** Subtitle mode keeps this many items on screen (finalized + the streaming partial); older ones fade out of view. */
export const VISIBLE_ROWS = 6;

/** The rows to show: all of them, or only the newest VISIBLE_ROWS (the rest stays in state for the full transcript). */
export function visibleRows(rows: readonly PanelRow[], showAll: boolean): PanelRow[] {
  return showAll || rows.length <= VISIBLE_ROWS ? [...rows] : rows.slice(rows.length - VISIBLE_ROWS);
}

/**
 * The transcript area. Subtitle mode (default): newest lines at the bottom, older ones fade and drop out.
 * Full mode: the whole list, scrollable, following the newest line.
 */
export function Subtitles({ rows, speakers, showAll, waiting }: { rows: readonly PanelRow[]; speakers: SpeakerViewMap; showAll: boolean; waiting?: boolean }) {
  const ref = useRef<HTMLDivElement | null>(null);
  const shown = useMemo(() => visibleRows(rows, showAll), [rows, showAll]);

  useEffect(() => {
    if (showAll) ref.current?.scrollTo?.({ top: ref.current.scrollHeight });
  }, [showAll, rows.length]);

  return (
    <div
      className={showAll ? 'subs is-all' : 'subs'}
      ref={ref}
      role="log"
      aria-live="polite"
      aria-relevant="additions text"
      aria-label="Canlı altyazı"
      tabIndex={showAll ? 0 : undefined}
    >
      <div className="subs-list">
      {shown.length === 0 && waiting && (
        <div className="subs-empty">
          <svg width="40" height="40" viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
            <circle cx="12" cy="16" r="8.5" stroke="#c9772e" strokeWidth="2.5" />
            <circle cx="20" cy="16" r="8.5" stroke="#147d6c" strokeWidth="2.5" />
          </svg>
          <strong>Konuşma bekleniyor</strong>
          <span>Biri konuşunca altyazı burada akar.</span>
        </div>
      )}
      {shown.map((r, i) => {
        const view = resolveSpeaker(speakers, r.speakerId);
        const prev = i > 0 ? resolveSpeaker(speakers, shown[i - 1]!.speakerId) : null;
        const repeat = view !== null && prev !== null && prev.name === view.name && prev.colorIndex === view.colorIndex;
        return <TranscriptRow key={r.id} row={r} speaker={repeat ? null : view} {...(showAll ? {} : { age: shown.length - 1 - i })} />;
      })}
      </div>
    </div>
  );
}
