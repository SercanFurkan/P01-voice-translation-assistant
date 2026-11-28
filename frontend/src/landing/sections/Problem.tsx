export default function Problem() {
  return (
    <section className="lp-beat lp-problem" data-beat="problem" data-testid="beat-problem" aria-labelledby="problem-title">
      <div className="lp-problem__dim" data-story="problem-dim" aria-hidden="true" />
      <div className="lp-bubbles" aria-hidden="true">
        <p className="lp-bubble lp-bubble--tr lp-b1" lang="tr" data-story="bubble">Kararı herkes duydu mu?</p>
        <p className="lp-bubble lp-bubble--en lp-b2" lang="en" data-story="bubble">Wait, which date did we pick?</p>
        <p className="lp-bubble lp-bubble--tr lp-b3" lang="tr" data-story="bubble">Cuma günü diyorduk.</p>
        <p className="lp-bubble lp-bubble--en lp-b4" lang="en" data-story="bubble">I missed that part.</p>
      </div>
      <h2 id="problem-title" className="lp-problem__title">Half the room missed what was decided.</h2>
    </section>
  );
}
