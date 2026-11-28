import { forwardRef } from 'react';
import { Link } from 'react-router';
import { GlassPanel } from '../../components/GlassPanel';
import { Logo } from '../../components/Logo';
import '../../components/components.css';
import { LaptopIllustration } from './LaptopIllustration';

interface StageProps {
  /** `story` renders the WebGL canvas; otherwise the static illustration is shown. */
  story: boolean;
}

/** Hero, laptop scene lead-in and the DOM caption card that the 3D screen hands over to. */
const Stage = forwardRef<HTMLCanvasElement, StageProps>(function Stage({ story }, canvasRef) {
  return (
    <section className="lp-stage" data-beat="stage">
      <div className="lp-stage__sticky">
        <div className="lp-stage__backdrop" aria-hidden="true" />
        {story ? <canvas ref={canvasRef} className="lp-canvas" aria-hidden="true" data-testid="lp-canvas" /> : null}

        <section className="lp-hero" data-beat="hero" data-testid="beat-hero" aria-labelledby="hero-title">
          <div className="lp-hero__copy" data-story="hero-copy">
            <Logo className="lp-brand" />
            <h1 id="hero-title">Speak Turkish. Read English. Leave with the decisions.</h1>
            <p className="lp-lede">Minuvo writes down what is said, translates it live and hands you the notes.</p>
            <div className="lp-actions">
              <Link className="mn-button" data-variant="primary" data-size="lg" to="/signup">
                Sign up
              </Link>
              <Link className="mn-button" data-variant="secondary" data-size="lg" to="/login">
                Log in
              </Link>
            </div>
          </div>
          {story ? null : <div className="lp-lidedge" aria-hidden="true" />}
        </section>

        <section className="lp-laptop" data-beat="laptop" data-testid="beat-laptop" aria-labelledby="lead-title">
          <div className="lp-lead" data-story="lead">
            <h2 id="lead-title">Half the room missed what was decided.</h2>
          </div>
          {story ? null : (
            <>
              <div className="lp-wordmark" aria-hidden="true">
                Minuvo
              </div>
              <LaptopIllustration />
            </>
          )}
          <GlassPanel
            strength="strong"
            className="lp-caption"
            data-story="stage-card"
            role="group"
            aria-label="Live caption example"
          >
            <p className="lp-caption__tag">Live captions</p>
            <div className="lp-caption__line">
              <p lang="tr" className="lp-orig">
                Taslağı cuma günü gözden geçirelim.
              </p>
              <p lang="en" className="lp-trans">
                Let's review the draft on Friday.
              </p>
            </div>
            <div className="lp-caption__line">
              <p lang="tr" className="lp-orig">
                Bütçeyi Selin onaylayacak.
              </p>
              <p lang="en" className="lp-trans">
                Selin will approve the budget.
              </p>
            </div>
          </GlassPanel>
        </section>
      </div>
    </section>
  );
});

export default Stage;
