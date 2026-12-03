import { useId } from 'react';
import type { ActionItem, MeetingNotes, NoteItem } from '@p01/shared';
import { copy, UI_LANG } from '../../copy/copy';
import { ownerLabel, speakerNames, type SpeakerIndex } from '../../speakers/speaker-index';
import { useSpeakerIndex } from '../../speakers/speakers-context';
import { readKeywords } from './PrintNotes';
import './notes.css';

export interface NotesDocumentProps {
  notes: MeetingNotes;
  /** Compact layout for the live side panel: no title, action items as short rows. */
  compact?: boolean;
}

function ItemList({ items, lang, speakers }: { items: readonly NoteItem[]; lang: string; speakers: SpeakerIndex }) {
  return (
    <ul className="nd-list" lang={lang}>
      {items.map((item, index) => {
        const who = speakerNames(item.speakerIds, speakers);
        return (
          <li key={index} dir="auto">
            {item.text}
            {who.length > 0 ? (
              <span className="nd-meta">
                {' '}
                <bdi>{who.join(', ')}</bdi>
              </span>
            ) : null}
          </li>
        );
      })}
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
  speakers,
}: {
  items: readonly ActionItem[];
  lang: string;
  compact?: boolean;
  labelledBy: string;
  speakers: SpeakerIndex;
}) {
  if (compact) {
    return (
      <ul className="nd-list" lang={lang}>
        {items.map((item, index) => (
          <li key={index}>
            <span dir="auto">{item.task}</span>
            <span className="nd-meta">
              {ownerLabel(item, speakers) ? <bdi>{ownerLabel(item, speakers)}</bdi> : <Missing>{copy.notes.unassigned}</Missing>}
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
          <th scope="col" lang={UI_LANG}>{copy.notes.owner}</th>
          <th scope="col" lang={UI_LANG}>{copy.notes.task}</th>
          <th scope="col" lang={UI_LANG}>{copy.notes.due}</th>
        </tr>
      </thead>
      <tbody>
        {items.map((item, index) => (
          <tr key={index}>
            <td data-label={copy.notes.owner}>
              {ownerLabel(item, speakers) ? <bdi>{ownerLabel(item, speakers)}</bdi> : <Missing>{copy.notes.unassigned}</Missing>}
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
  const speakers = useSpeakerIndex();
  return (
    <div className="nd" data-compact={compact ? 'true' : undefined}>
      {!compact && notes.title ? (
        <h3 className="nd-title" lang={lang} dir="auto">
          {notes.title}
        </h3>
      ) : null}
      {notes.overview ? (
        <section className="nd-section">
          {!compact ? <h4 lang={UI_LANG}>Summary</h4> : null}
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
          <h4 lang={UI_LANG}>{copy.notes.keyPoints}</h4>
          <ItemList items={notes.keyPoints} lang={lang} speakers={speakers} />
        </section>
      ) : null}

      <section className="nd-section">
        <h4 lang={UI_LANG}>{copy.notes.decisions}</h4>
        {notes.decisions.length === 0 ? (
          <p className="nd-empty">{copy.notes.noDecisions}</p>
        ) : (
          <ItemList items={notes.decisions} lang={lang} speakers={speakers} />
        )}
      </section>

      <section className="nd-section">
        <h4 id={actionsTitleId} lang={UI_LANG}>{copy.notes.actionItems}</h4>
        {notes.actionItems.length === 0 ? (
          <p className="nd-empty">{copy.notes.noActions}</p>
        ) : (
          <ActionItems
            items={notes.actionItems}
            lang={lang}
            compact={compact}
            labelledBy={actionsTitleId}
            speakers={speakers}
          />
        )}
      </section>

      <section className="nd-section">
        <h4 lang={UI_LANG}>{copy.notes.openQuestions}</h4>
        {notes.openQuestions.length === 0 ? (
          <p className="nd-empty">{copy.notes.noOpenQuestions}</p>
        ) : (
          <ItemList items={notes.openQuestions} lang={lang} speakers={speakers} />
        )}
      </section>
    </div>
  );
}
