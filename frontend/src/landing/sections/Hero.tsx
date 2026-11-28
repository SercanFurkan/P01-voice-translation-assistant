import { Link } from 'react-router';

export default function Hero() {
  return (
    <section className="lp-beat lp-hero" data-beat="hero" data-testid="beat-hero" aria-labelledby="hero-title">
      <div className="lp-hero__copy" data-story="hero-copy">
        <p className="lp-brand">
          <span className="lp-mark" aria-hidden="true" />
          Minuvo
        </p>
        <h1 id="hero-title">Speak Turkish. Read English. Leave with the decisions.</h1>
        <p className="lp-lede">
          Minuvo listens to your meeting, writes down what is said, translates it as it happens and hands you the
          notes when you finish.
        </p>
        <div className="lp-actions">
          <Link className="lp-btn lp-btn--primary" to="/signup">
            Sign up
          </Link>
          <Link className="lp-btn lp-btn--ghost" to="/login">
            Log in
          </Link>
        </div>
      </div>
      <div className="lp-glass lp-caption" data-story="hero-card" role="group" aria-label="Live caption example">
        <p className="lp-caption__tag">Live captions</p>
        <div className="lp-caption__line" data-story="hero-line">
          <p lang="tr" className="lp-orig">Taslağı cuma günü gözden geçirelim.</p>
          <p lang="en" className="lp-trans">Let's review the draft on Friday.</p>
        </div>
        <div className="lp-caption__line" data-story="hero-line">
          <p lang="tr" className="lp-orig">Bütçeyi Selin onaylayacak.</p>
          <p lang="en" className="lp-trans">Selin will approve the budget.</p>
        </div>
      </div>
    </section>
  );
}
