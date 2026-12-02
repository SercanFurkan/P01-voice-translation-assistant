import { useId } from 'react';
import type { ActionItem, MeetingNotes, NoteItem } from '@p01/shared';
import { copy } from '../../copy/copy';
import { readKeywords } from './PrintNotes';
import './notes.css';

export interface NotesDocumentProps {
  notes: MeetingNotes;
  /** Compact layout for the live side panel: no title, action items as short rows. */
  compact?: boolean;
}

function ItemList({ items, lang }: { items: readonly NoteItem[]; lang: string }) {
  return (
    <ul className="nd-list" lang={lang}>
      {items.map((item, index) => (
        <li key={index} dir="auto">
          {item.text}
        </li>
      ))}
    </ul>
  );
}

function Missing({ children }: { children: string }) {
  return <span className="nd-missing">{children}</span>;
}

function ActionItems({
  items,
  lang,
  compact,
  labelledBy,
}: {
  items: readonly ActionItem[];
  lang: string;
  compact?: boolean;
  labelledBy: string;
}) {
  if (compact) {
    return (
      <ul className="nd-list" lang={lang}>
        {items.map((item, index) => (
          <li key={index}>
            <span dir="auto">{item.task}</span>
            <span className="nd-meta">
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
    <table className="nd-actions" aria-labelledby={labelledBy} lang={lang}>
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
              {item.owner ? <bdi>{item.owner}</bdi> : <Missing>{copy.notes.unassigned}</Missing>}
            </td>
            <td data-label={copy.notes.task} dir="auto">
              {item.task}
            </td>
            <td data-label={copy.notes.due}>
              {item.due ? <bdi>{item.due}</bdi> : <Missing>{copy.notes.noDue}</Missing>}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One language of meeting notes: summary, highlights, decisions, action items, open questions. */
export function NotesDocument({ notes, compact }: NotesDocumentProps) {
  const actionsTitleId = useId();
  const lang = notes.language;
  const keywords = readKeywords(notes);
  return (
    <div className="nd" data-compact={compact ? 'true' : undefined}>
      {!compact && notes.title ? (
        <h3 className="nd-title" lang={lang} dir="auto">
          {notes.title}
        </h3>
      ) : null}
      {notes.overview ? (
        <section className="nd-section">
          {!compact ? <h4>Summary</h4> : null}
          <p className="nd-overview" lang={lang} dir="auto">
            {notes.overview}
          </p>
          {keywords.length > 0 ? (
            <ul className="nd-chips" aria-label="Keywords" lang={lang}>
              {keywords.map((word) => (
                <li key={word} dir="auto">
                  {word}
                </li>
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}

      {notes.keyPoints.length > 0 ? (
        <section className="nd-section">
          <h4>{copy.notes.keyPoints}</h4>
          <ItemList items={notes.keyPoints} lang={lang} />
        </section>
      ) : null}

      <section className="nd-section">
        <h4>{copy.notes.decisions}</h4>
        {notes.decisions.length === 0 ? (
          <p className="nd-empty">{copy.notes.noDecisions}</p>
        ) : (
          <ItemList items={notes.decisions} lang={lang} />
        )}
      </section>

      <section className="nd-section">
        <h4 id={actionsTitleId}>{copy.notes.actionItems}</h4>
        {notes.actionItems.length === 0 ? (
          <p className="nd-empty">{copy.notes.noActions}</p>
        ) : (
          <ActionItems items={notes.actionItems} lang={lang} compact={compact} labelledBy={actionsTitleId} />
        )}
      </section>

      <section className="nd-section">
        <h4>{copy.notes.openQuestions}</h4>
        {notes.openQuestions.length === 0 ? (
          <p className="nd-empty">{copy.notes.noOpenQuestions}</p>
        ) : (
          <ItemList items={notes.openQuestions} lang={lang} />
        )}
      </section>
    </div>
  );
}
