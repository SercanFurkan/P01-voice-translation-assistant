import { Link } from 'react-router';
import { GlassPanel } from '../../components/GlassPanel';
import { Logo } from '../../components/Logo';
import '../../components/components.css';

export default function Hero() {
  return (
    <section className="lp-beat lp-hero" data-beat="hero" data-testid="beat-hero" aria-labelledby="hero-title">
      <div className="lp-hero__copy" data-story="hero-copy">
        <Logo className="lp-brand" />
        <h1 id="hero-title">Speak Turkish. Read English. Leave with the decisions.</h1>
        <p className="lp-lede">
          Minuvo listens to your meeting, writes down what is said, translates it as it happens and hands you the
          notes when you finish.
        </p>
        <div className="lp-actions">
          <Link className="mn-button" data-variant="primary" data-size="lg" to="/signup">
            Sign up
          </Link>
          <Link className="mn-button" data-variant="secondary" data-size="lg" to="/login">
            Log in
          </Link>
        </div>
      </div>
      <GlassPanel strength="strong" className="lp-caption" data-story="hero-card" role="group" aria-label="Live caption example">
        <p className="lp-caption__tag">Live captions</p>
        <div className="lp-caption__line" data-story="hero-line">
          <p lang="tr" className="lp-orig">Taslağı cuma günü gözden geçirelim.</p>
          <p lang="en" className="lp-trans">Let's review the draft on Friday.</p>
        </div>
        <div className="lp-caption__line" data-story="hero-line">
          <p lang="tr" className="lp-orig">Bütçeyi Selin onaylayacak.</p>
          <p lang="en" className="lp-trans">Selin will approve the budget.</p>
        </div>
      </GlassPanel>
    </section>
  );
}
