import { Link } from 'react-router';

export default function Close() {
  return (
    <section className="lp-beat lp-close" data-beat="close" data-testid="beat-close" aria-labelledby="close-title">
      <div className="lp-close__copy" data-story="close-copy">
        <h2 id="close-title">Your next meeting, written down.</h2>
        <Link className="lp-btn lp-btn--primary" to="/signup">
          Create your account
        </Link>
        <p className="lp-note">
          Already have one? <Link to="/login">Log in</Link>
        </p>
      </div>
    </section>
  );
}
