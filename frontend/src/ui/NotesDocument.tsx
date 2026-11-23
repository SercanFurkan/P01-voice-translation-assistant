import { useId } from 'react';
import type { ActionItem, MeetingNotes, NoteItem, SegmentId } from '@p01/shared';
import { formatClock } from '../state/session-store';
import { copy } from './copy';

export interface NotesDocumentProps {
  notes: MeetingNotes;
  /** Segment start times, used to label the "jump to source" links. */
  segmentTimes?: ReadonlyMap<SegmentId, number>;
  /** Called with the first source segment of an item. Without it no link is rendered. */
  onJumpToSource?: (segmentId: SegmentId) => void;
  /** Compact layout for the live side panel: no title block, action items as list rows. */
  compact?: boolean;
}

function SourceLink({ ids, segmentTimes, onJump }: {
  ids: readonly SegmentId[];
  segmentTimes?: ReadonlyMap<SegmentId, number>;
  onJump?: (segmentId: SegmentId) => void;
}) {
  const first = ids[0];
  const startMs = first !== undefined ? segmentTimes?.get(first) : undefined;
  if (first === undefined || startMs === undefined || !onJump) return null;
  const clock = formatClock(startMs);
  return (
    <button type="button" className="time-link" aria-label={copy.notes.jumpToSource(clock)} onClick={() => onJump(first)}>
      {clock}
    </button>
  );
}

function ItemList({ items, notes, segmentTimes, onJump }: {
  items: readonly NoteItem[];
  notes: MeetingNotes;
  segmentTimes?: ReadonlyMap<SegmentId, number>;
  onJump?: (segmentId: SegmentId) => void;
}) {
  return (
    <ul lang={notes.language}>
      {items.map((item, index) => (
        <li key={index}>
          <span dir="auto">{item.text}</span>
          <SourceLink ids={item.sourceSegmentIds} segmentTimes={segmentTimes} onJump={onJump} />
        </li>
      ))}
    </ul>
  );
}

function Missing({ children }: { children: string }) {
  return <span className="faint" lang="tr">{children}</span>;
}

function ActionItems({ items, notes, segmentTimes, onJump, compact }: {
  items: readonly ActionItem[];
  notes: MeetingNotes;
  segmentTimes?: ReadonlyMap<SegmentId, number>;
  onJump?: (segmentId: SegmentId) => void;
  compact?: boolean;
}) {
  const titleId = useId();
  const lang = notes.language;
  if (compact) {
    return (
      <ul className="action-list" lang={lang}>
        {items.map((item, index) => (
          <li key={index}>
            <span dir="auto">{item.task}</span>
            <span className="action-list__meta">
              {item.owner ? <bdi>{item.owner}</bdi> : <Missing>{copy.notes.unassigned}</Missing>}
              {' · '}
              {item.due ? <bdi>{item.due}</bdi> : <Missing>{copy.notes.noDue}</Missing>}
            </span>
          </li>
        ))}
      </ul>
    );
  }
  return (
    <div className="table-wrap">
      <table className="actions-table" aria-labelledby={titleId}>
        <caption className="visually-hidden" id={titleId}>{copy.notes.actionItems}</caption>
        <thead>
          <tr>
            <th scope="col">{copy.notes.owner}</th>
            <th scope="col">{copy.notes.task}</th>
            <th scope="col">{copy.notes.due}</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => (
            <tr key={index}>
              <td data-label={copy.notes.owner}>
                {item.owner ? <bdi lang={lang}>{item.owner}</bdi> : <Missing>{copy.notes.unassigned}</Missing>}
              </td>
              <td className="actions-table__task" data-label={copy.notes.task} lang={lang} dir="auto">
                {item.task}
                <SourceLink ids={item.sourceSegmentIds} segmentTimes={segmentTimes} onJump={onJump} />
              </td>
              <td data-label={copy.notes.due}>
                {item.due ? <bdi lang={lang}>{item.due}</bdi> : <Missing>{copy.notes.noDue}</Missing>}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** One language of meeting notes: overview, key points, decisions, action items and open questions. */
export function NotesDocument({ notes, segmentTimes, onJumpToSource, compact }: NotesDocumentProps) {
  const shared = { notes, segmentTimes, onJump: onJumpToSource };
  return (
    <div className={`notes-doc${compact ? ' notes-doc--compact' : ''}`}>
      {!compact && (
        <div className="notes-doc__intro" lang={notes.language}>
          <h3 className="notes-doc__title" dir="auto">{notes.title}</h3>
        </div>
      )}
      {notes.overview && <p className="notes-doc__overview" lang={notes.language} dir="auto">{notes.overview}</p>}

      {notes.keyPoints.length > 0 && (
        <section className="notes-section">
          <h4>{copy.notes.keyPoints}</h4>
          <ItemList items={notes.keyPoints} {...shared} />
        </section>
      )}

      <section className="notes-section">
        <h4>{copy.notes.decisions}</h4>
        {notes.decisions.length === 0 ? (
          <p className="hint">{copy.notes.noDecisions}</p>
        ) : (
          <ItemList items={notes.decisions} {...shared} />
        )}
      </section>

      <section className="notes-section">
        <h4>{copy.notes.actionItems}</h4>
        {notes.actionItems.length === 0 ? (
          <p className="hint">{copy.notes.noActions}</p>
        ) : (
          <ActionItems items={notes.actionItems} compact={compact} {...shared} />
        )}
      </section>

      <section className="notes-section">
        <h4>{copy.notes.openQuestions}</h4>
        {notes.openQuestions.length === 0 ? (
          <p className="hint">{copy.notes.noOpenQuestions}</p>
        ) : (
          <ItemList items={notes.openQuestions} {...shared} />
        )}
      </section>
    </div>
  );
}
