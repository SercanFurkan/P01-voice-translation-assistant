import { useEffect, useRef, useState } from 'react';
import type { LiveNotesHealth, MeetingNotes } from '@p01/shared';
import { GlassPanel } from '../../components/GlassPanel';
import { Icon } from '../../components/Icon';
import { copy } from '../../copy/copy';
import { formatClock } from '../../state/session-store';
import { NotesDocument } from '../ended/NotesDocument';

export interface LiveNotesPanelProps {
  notes: MeetingNotes | null;
  health: LiveNotesHealth | null;
  /** Session start, used to show "Updated 00:41" as meeting time. */
  startedAt: string | null;
}

const ANNOUNCE_EVERY_MS = 60_000;

/** One polite announcement per batch of updates, at most once a minute (the panel is not a live region). */
function useThrottledAnnouncement(stamp: string | null): string {
  const [text, setText] = useState('');
  const lastAt = useRef<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (!stamp) return;
    const announce = () => {
      lastAt.current = Date.now();
      timer.current = null;
      // A trailing no-break space makes the live region re-announce identical text.
      setText((previous) => (previous === copy.notes.liveUpdated ? `${copy.notes.liveUpdated} ` : copy.notes.liveUpdated));
    };
    const wait = lastAt.current === null ? 0 : ANNOUNCE_EVERY_MS - (Date.now() - lastAt.current);
    if (wait <= 0) announce();
    else if (timer.current === null) timer.current = setTimeout(announce, wait);
  }, [stamp]);
  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );
  return text;
}

/** Side panel with the draft notes of the running meeting. */
export function LiveNotesPanel({ notes, health, startedAt }: LiveNotesPanelProps) {
  const announcement = useThrottledAnnouncement(notes?.generatedAt ?? null);
  const paused = health === 'degraded' || health === 'down';
  let updated: string | null = null;
  if (notes && startedAt) {
    const delta = Date.parse(notes.generatedAt) - Date.parse(startedAt);
    if (!Number.isNaN(delta)) updated = copy.notes.updatedAt(formatClock(delta));
  }

  return (
    <GlassPanel as="aside" strength="strong" className="lnotes" aria-labelledby="live-notes-title">
      <p className="visually-hidden" role="status">
        {announcement}
      </p>
      <header className="lnotes__header">
        <h2 id="live-notes-title">{copy.notes.live}</h2>
        {updated ? <span className="lnotes__updated">{updated}</span> : null}
      </header>
      <div className="lnotes__body">
        {paused ? (
          <p className="lnotes__paused" role="status">
            <Icon name="triangle-alert" size={18} />
            {copy.notes.livePaused}
          </p>
        ) : null}
        {notes ? (
          <NotesDocument notes={notes} compact />
        ) : (
          <p className="lnotes__empty">{copy.notes.liveEmpty}</p>
        )}
      </div>
    </GlassPanel>
  );
}
