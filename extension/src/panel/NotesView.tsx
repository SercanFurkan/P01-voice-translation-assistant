import type { MeetingNotes } from '@p01/shared';
import { resolveSpeaker, type SpeakerViewMap } from './speakers';

/** Notes in the panel: overview, key points, decisions and action items (owner bold and coloured, due as a chip). */
export function NotesView({ notes, speakers }: { notes: MeetingNotes; speakers?: SpeakerViewMap }) {
  return (
    <section className="notes" lang={notes.language}>
      <h3>{notes.title}</h3>
      <p>{notes.overview}</p>
      {notes.keyPoints.length > 0 && <ul>{notes.keyPoints.map((k, i) => <li key={i}>{k.text}</li>)}</ul>}
      {notes.decisions.length > 0 && (
        <>
          <h4 className="h-decisions">Kararlar</h4>
          <ul className="decisions">{notes.decisions.map((k, i) => <li key={i}>{k.text}</li>)}</ul>
        </>
      )}
      {notes.actionItems.length > 0 && (
        <>
          <h4 className="h-actions">Aksiyon maddeleri</h4>
          <ul className="actions">
            {notes.actionItems.map((a, i) => {
              const owner = (speakers && resolveSpeaker(speakers, a.ownerSpeakerId)?.name) || a.owner;
              return (
                <li key={i}>
                  {owner && <strong className="owner">{owner}</strong>}
                  {owner ? ': ' : ''}
                  <span className="task">{a.task}</span>
                  {a.due && <span className="due"> {a.due}</span>}
                </li>
              );
            })}
          </ul>
        </>
      )}
      {notes.openQuestions.length > 0 && (
        <>
          <h4>Açık sorular</h4>
          <ul>{notes.openQuestions.map((k, i) => <li key={i}>{k.text}</li>)}</ul>
        </>
      )}
    </section>
  );
}
