import { forwardRef } from 'react';
import { Link } from 'react-router';
import { GlassPanel } from '../../components/GlassPanel';
import { Logo } from '../../components/Logo';
import '../../components/components.css';
import { DEMO_NOTES, DEMO_TURNS, PARTICIPANTS } from '../scene/screen-demo';
import { LaptopIllustration } from './LaptopIllustration';

interface StageProps {
  /** `story` renders the WebGL canvas; otherwise the static illustration is shown. */
  story: boolean;
}

/** Hero, laptop scene lead-in and the DOM caption card that the 3D screen hands over to. */
const Stage = forwardRef<HTMLDivElement, StageProps>(function Stage({ story }, canvasRef) {
  return (
    <section className="lp-stage" data-beat="stage">
      <div className="lp-stage__sticky">
        <div className="lp-stage__backdrop" aria-hidden="true" />
        {story ? <div ref={canvasRef} className="lp-canvas-host" aria-hidden="true" data-testid="lp-canvas" /> : null}

        <section className="lp-hero" data-beat="hero" data-testid="beat-hero" aria-labelledby="hero-title">
          <div className="lp-hero__copy" data-story="hero-copy">
            <Logo className="lp-brand" />
            <h1 id="hero-title">Every language in the room. One set of notes.</h1>
            <p className="lp-lede">Minuvo listens in 10 languages, translates every line live and writes the notes when the meeting ends.</p>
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
            aria-label="Meeting with live captions and notes example"
          >
            <div className="lp-meet__main">
              <ul className="lp-people" aria-label="Participants">
                {PARTICIPANTS.map((p, i) => (
                  <li key={p.name} className="lp-person" data-speaking={i === DEMO_TURNS[0]!.speaker ? 'true' : undefined}>
                    <span className="lp-avatar" aria-hidden="true" style={{ background: p.tint, color: p.ink }}>
                      {p.name[0]}
                    </span>
                    <span className="lp-person__name">{p.name}</span>
                  </li>
                ))}
              </ul>
              <p className="lp-caption__tag">Live captions</p>
              {[0, 2, 3].map((n) => {
                const turn = DEMO_TURNS[n]!;
                const speaker = PARTICIPANTS[turn.speaker]!;
                return (
                  <div key={turn.original} className="lp-caption__line">
                    <p className="lp-speaker">
                      {speaker.name} <span className="lp-lang">{speaker.lang} to {turn.to}</span>
                    </p>
                    <p lang={speaker.lang.toLowerCase()} dir={speaker.rtl ? 'rtl' : undefined} className="lp-orig">
                      {turn.original}
                    </p>
                    <p lang={turn.to.toLowerCase()} className="lp-trans">
                      {turn.translation}
                    </p>
                  </div>
                );
              })}
            </div>
            <aside className="lp-notes-mini" aria-label="Minuvo notes">
              <p className="lp-caption__tag">Minuvo notes</p>
              <p className="lp-notes-mini__label">Summary</p>
              <p>{DEMO_NOTES.summary}</p>
              <p className="lp-notes-mini__label">Decision</p>
              <p>{DEMO_NOTES.decision}</p>
              <p className="lp-notes-mini__label">Action</p>
              <p>
                <span className="lp-chip lp-chip--who">{DEMO_NOTES.action.who}</span> {DEMO_NOTES.action.what}{' '}
                <span className="lp-chip lp-chip--when">{DEMO_NOTES.action.when}</span>
              </p>
              <p className="lp-notes-mini__label">Keywords</p>
              <p className="lp-chips">
                {DEMO_NOTES.keywords.map((k) => (
                  <span key={k} className="lp-chip">
                    {k}
                  </span>
                ))}
              </p>
            </aside>
          </GlassPanel>
        </section>
      </div>
    </section>
  );
});

export default Stage;
