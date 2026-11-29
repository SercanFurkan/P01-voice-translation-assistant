import { GlassPanel } from '../../components/GlassPanel';

const ITEMS = [
  { title: 'Any language to any language', body: 'Ten languages, in any direction. Everyone speaks their own.' },
  { title: 'Live transcript and translation', body: 'Each sentence appears as it is spoken, with the translation right under it.' },
  { title: 'Notes that catch what matters', body: 'Summary, key points, decisions, action items and keywords, ready when you hang up.' },
  { title: 'Export as PDF or Markdown', body: 'A clean notes page with the full transcript, or a file for your own tools.' },
] as const;

export const LANDING_LANGUAGES = [
  'Turkish',
  'English',
  'German',
  'French',
  'Spanish',
  'Italian',
  'Portuguese',
  'Dutch',
  'Russian',
  'Arabic',
] as const;

function LanguagesCard() {
  return (
    <>
      <p className="lp-card__tag">10 languages</p>
      <ul className="lp-langs" aria-label="Supported languages">
        {LANDING_LANGUAGES.map((name) => (
          <li key={name} className="lp-chip">
            {name}
          </li>
        ))}
      </ul>
      <p className="lp-card__tag">German to French</p>
      <div className="lp-pair">
        <p lang="de" className="lp-orig">
          Wir brauchen bis Freitag mehr Zeit.
        </p>
        <p lang="fr" className="lp-trans">
          Il nous faut plus de temps jusqu&apos;à vendredi.
        </p>
      </div>
    </>
  );
}

function TranscriptCard() {
  return (
    <>
      <p className="lp-card__tag">Live transcript and translation</p>
      <div className="lp-pair lp-row--dim">
        <p lang="tr" className="lp-orig">
          Toplantıya hoş geldiniz.
        </p>
        <p lang="en" className="lp-trans">
          Welcome to the meeting.
        </p>
      </div>
      <div className="lp-pair">
        <p lang="tr" className="lp-orig">
          Bütçeyi ben onaylayacağım.
        </p>
        <p lang="en" className="lp-trans">
          I will approve the budget.
        </p>
      </div>
      <p lang="tr" className="lp-row lp-row--interim">
        Taslağı cuma günü gözden
      </p>
    </>
  );
}

function NotesCard() {
  return (
    <>
      <p className="lp-card__tag">Summary</p>
      <p className="lp-row">The draft needs more time. The budget still needs approval.</p>
      <p className="lp-card__tag">Key points</p>
      <p className="lp-note">Review slips by one day. The budget owner is clear.</p>
      <p className="lp-card__tag">Decision</p>
      <p className="lp-row">Draft review moves to Friday.</p>
      <p className="lp-card__tag">Action items</p>
      <ul className="lp-actions-list">
        <li>
          <span>Selin</span>
          <span>Approve the budget</span>
          <span>Friday</span>
        </li>
      </ul>
      <p className="lp-card__tag">Keywords</p>
      <ul className="lp-langs" aria-label="Keywords">
        {['budget', 'draft', 'Friday'].map((k) => (
          <li key={k} className="lp-chip">
            {k}
          </li>
        ))}
      </ul>
    </>
  );
}

/** Miniature of the printable notes page (decorative; the real one is the A4 print view). */
export function PdfPreview() {
  return (
    <div className="lp-pdf" aria-hidden="true">
      <div className="lp-pdf__head">
        <span className="lp-pdf__logo" />
        <i className="lp-pdf__bar lp-pdf__bar--title" />
      </div>
      <i className="lp-pdf__bar lp-pdf__bar--meta" />
      <b className="lp-pdf__h" />
      <i className="lp-pdf__bar" />
      <i className="lp-pdf__bar lp-pdf__bar--short" />
      <b className="lp-pdf__h" />
      <i className="lp-pdf__bar" />
      <b className="lp-pdf__h" />
      <div className="lp-pdf__table">
        <i />
        <i />
        <i />
      </div>
      <b className="lp-pdf__h" />
      <i className="lp-pdf__bar lp-pdf__bar--short" />
    </div>
  );
}

function DownloadCard() {
  return (
    <>
      <p className="lp-card__tag">Downloads</p>
      <div className="lp-export">
        <PdfPreview />
        <ul className="lp-files">
          {[
            ['Meeting notes', 'PDF'],
            ['meeting-notes.md', 'Markdown'],
            ['transcript.txt', 'Text'],
          ].map(([name, kind]) => (
            <li key={name}>
              <span>{name}</span>
              <span className="lp-file__btn">{kind}</span>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

const CARDS = [LanguagesCard, TranscriptCard, NotesCard, DownloadCard];

export default function Features() {
  return (
    <section className="lp-features" data-beat="features" data-testid="beat-features" aria-labelledby="features-title">
      <div className="lp-features__sticky">
        <div className="lp-features__left">
          <h2 id="features-title">From speech to decisions.</h2>
          <ol className="lp-feat-list">
            {ITEMS.map((item, i) => (
              <li key={item.title} className="lp-feat" data-feature={i}>
                <h3>{item.title}</h3>
                <p>{item.body}</p>
                <span className="lp-feat__bar" aria-hidden="true">
                  <i />
                </span>
              </li>
            ))}
          </ol>
        </div>
        <div className="lp-feat-cards">
          {CARDS.map((Card, i) => (
            <GlassPanel
              key={ITEMS[i]!.title}
              strength="strong"
              className="lp-feat-card"
              data-card={i}
              role="group"
              aria-label={`${ITEMS[i]!.title} example`}
            >
              <Card />
            </GlassPanel>
          ))}
        </div>
      </div>
    </section>
  );
}
