import { Link } from 'react-router';
import { GlassPanel } from '../../components/GlassPanel';
import '../../components/components.css';

const FACTS = ['Free demo accounts', 'Works in Chrome and Edge', '10 languages'];

export default function Close() {
  return (
    <section className="lp-beat lp-close" data-beat="close" data-testid="beat-close" aria-labelledby="close-title">
      <GlassPanel strength="strong" className="lp-close__panel">
        <div className="lp-close__copy" data-story="close-copy">
          <h2 id="close-title">Your next meeting, written down.</h2>
          <p className="lp-close__lede">Pick your languages, start a meeting and leave with notes you can send.</p>
          <div className="lp-close__cta">
            <Link className="mn-button" data-variant="primary" data-size="lg" to="/signup">
              Create your account
            </Link>
            <p className="lp-note">
              Already have one? <Link to="/login">Log in</Link>
            </p>
          </div>
          <ul className="lp-close__facts" aria-label="Good to know">
            {FACTS.map((f) => (
              <li key={f}>{f}</li>
            ))}
          </ul>
        </div>
        <div className="lp-close__card" role="group" aria-label="Meeting notes example">
          <p className="lp-caption__tag">Minuvo notes</p>
          <p className="lp-close__title">Budget review</p>
          <p className="lp-close__sum">The team agreed to cap the budget and send a draft by Friday.</p>
          <p className="lp-chips">
            {['budget', 'draft', 'Friday'].map((k) => (
              <span key={k} className="lp-chip">
                {k}
              </span>
            ))}
          </p>
          <p className="lp-close__action">
            <span className="lp-chip lp-chip--who">Selin</span> Approve the budget <span className="lp-chip lp-chip--when">Friday</span>
          </p>
          <p className="lp-chips lp-close__exports">
            <span className="lp-chip">PDF</span>
            <span className="lp-chip">Notion</span>
          </p>
        </div>
      </GlassPanel>
    </section>
  );
}
