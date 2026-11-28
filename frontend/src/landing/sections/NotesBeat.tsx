import { GlassPanel } from '../../components/GlassPanel';

export default function NotesBeat() {
  return (
    <section className="lp-beat lp-notes" data-beat="notes" data-testid="beat-notes" aria-labelledby="notes-title">
      <h2 id="notes-title">Notes you did not have to take.</h2>
      <div className="lp-notes__stage">
        <div className="lp-notes__transcript">
          <p data-story="notes-line" className="lp-orig" lang="tr">Taslağı cuma günü gözden geçirelim.</p>
          <p data-story="notes-line" className="lp-trans" lang="en">Let's review the draft on Friday.</p>
          <p data-story="notes-line" className="lp-orig" lang="tr">Bütçeyi Selin onaylayacak.</p>
          <p data-story="notes-line" className="lp-trans" lang="en">Selin will approve the budget.</p>
        </div>
        <div className="lp-notes__cards">
          <GlassPanel as="article" strength="strong" className="lp-card" data-story="note-card">
            <h3>Summary</h3>
            <p>The draft gets reviewed on Friday and the budget goes to Selin for approval.</p>
          </GlassPanel>
          <GlassPanel as="article" strength="strong" className="lp-card" data-story="note-card">
            <h3>Decisions</h3>
            <p>Review the draft on Friday.</p>
          </GlassPanel>
          <GlassPanel as="article" strength="strong" className="lp-card" data-story="note-card">
            <h3>Action items</h3>
            <p className="lp-action">
              <span>Selin</span>
              <span>Approve the budget</span>
              <span>Friday</span>
            </p>
          </GlassPanel>
          <span className="lp-download" data-story="note-download">Download .md</span>
        </div>
      </div>
    </section>
  );
}
