import { GlassPanel } from '../../components/GlassPanel';

const ITEMS = [
  { title: 'Live transcript', body: 'Every sentence shows up on screen as it is spoken.' },
  { title: 'Instant translation', body: 'The translation sits right under the original.' },
  { title: 'Decisions and action items', body: 'Who does what, and by when, pulled out for you.' },
  { title: 'Notes you can download', body: 'Transcript and notes as Markdown or plain text.' },
] as const;

function TranscriptCard() {
  return (
    <>
      <p className="lp-card__tag">Live transcript</p>
      <p lang="tr" className="lp-row lp-row--dim">
        Toplantıya hoş geldiniz.
      </p>
      <p lang="tr" className="lp-row">
        Taslağı cuma günü gözden geçirelim.
      </p>
      <p lang="tr" className="lp-row lp-row--interim">
        Bütçeyi Selin onay
      </p>
    </>
  );
}

function TranslationCard() {
  return (
    <>
      <p className="lp-card__tag">Turkish to English</p>
      <div className="lp-pair">
        <p lang="tr" className="lp-orig">
          Taslağı cuma günü gözden geçirelim.
        </p>
        <p lang="en" className="lp-trans">
          Let's review the draft on Friday.
        </p>
      </div>
      <div className="lp-pair">
        <p lang="tr" className="lp-orig">
          Bütçeyi Selin onaylayacak.
        </p>
        <p lang="en" className="lp-trans">
          Selin will approve the budget.
        </p>
      </div>
    </>
  );
}

function DecisionsCard() {
  return (
    <>
      <p className="lp-card__tag">Decision</p>
      <p className="lp-row">The budget goes to Selin for approval.</p>
      <p className="lp-card__tag">Action items</p>
      <ul className="lp-actions-list">
        <li>
          <span>Team</span>
          <span>Review the draft</span>
          <span>Friday</span>
        </li>
        <li>
          <span>Selin</span>
          <span>Approve the budget</span>
          <span>Next week</span>
        </li>
      </ul>
    </>
  );
}

function DownloadCard() {
  return (
    <>
      <p className="lp-card__tag">Downloads</p>
      <ul className="lp-files">
        {['meeting-notes.md', 'transcript.md', 'transcript.txt'].map((name) => (
          <li key={name}>
            <span>{name}</span>
            <span className="lp-file__btn">Download</span>
          </li>
        ))}
      </ul>
    </>
  );
}

const CARDS = [TranscriptCard, TranslationCard, DecisionsCard, DownloadCard];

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
