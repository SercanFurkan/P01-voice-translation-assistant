import type { MeetingNotes } from '@p01/shared';
import { resolveSpeaker, type SpeakerView, type SpeakerViewMap } from './speakers';

function Owner({ name, view }: { name: string; view: SpeakerView | null }) {
  return (
    <span className="chip" {...(view ? { 'data-color': view.colorIndex } : {})}>
      {view && <span className="spk-dot" aria-hidden="true" />}
      <strong className="owner">{name}</strong>
    </span>
  );
}

function Due({ text }: { text: string }) {
  return (
    <span className="due">
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" aria-hidden="true" focusable="false">
        <rect x="2" y="3" width="12" height="11" rx="2" />
        <path d="M2 6.5h12M5.5 1.5v3M10.5 1.5v3" strokeLinecap="round" />
      </svg>
      {text}
    </span>
  );
}

/** Notes in the panel, like the web app: overview, quiet key points, numbered decision cards, action item cards (owner chip, due chip). */
export function NotesView({ notes, speakers }: { notes: MeetingNotes; speakers?: SpeakerViewMap }) {
  return (
    <section className="notes" lang={notes.language}>
      <h3>{notes.title}</h3>
      <p className="overview">{notes.overview}</p>
      {notes.keyPoints.length > 0 && (
        <div className="nsec quiet">
          <h4>Önemli noktalar</h4>
          <ul>{notes.keyPoints.map((k, i) => <li key={i}>{k.text}</li>)}</ul>
        </div>
      )}
      {notes.decisions.length > 0 && (
        <div className="nsec">
          <h4 className="h-decisions">Kararlar</h4>
          <ol className="decisions">
            {notes.decisions.map((k, i) => (
              <li key={i}>
                <span className="no" aria-hidden="true">{i + 1}</span>
                <p>{k.text}</p>
              </li>
            ))}
          </ol>
        </div>
      )}
      {notes.actionItems.length > 0 && (
        <div className="nsec">
          <h4 className="h-actions">Aksiyon maddeleri</h4>
          <ul className="actions">
            {notes.actionItems.map((a, i) => {
              const view = speakers ? resolveSpeaker(speakers, a.ownerSpeakerId) : null;
              const owner = view?.name || a.owner;
              return (
                <li key={i}>
                  <span className="task">{a.task}</span>
                  {(owner || a.due) && (
                    <span className="meta">
                      {owner && <Owner name={owner} view={view} />}
                      {a.due && <Due text={a.due} />}
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {notes.openQuestions.length > 0 && (
        <div className="nsec quiet">
          <h4>Açık sorular</h4>
          <ul>{notes.openQuestions.map((k, i) => <li key={i}>{k.text}</li>)}</ul>
        </div>
      )}
    </section>
  );
}
