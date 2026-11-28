import { Link } from 'react-router';
import '../../components/components.css';

export default function Close() {
  return (
    <section className="lp-beat lp-close" data-beat="close" data-testid="beat-close" aria-labelledby="close-title">
      <div className="lp-close__copy" data-story="close-copy">
        <h2 id="close-title">Your next meeting, written down.</h2>
        <Link className="mn-button" data-variant="primary" data-size="lg" to="/signup">
          Create your account
        </Link>
        <p className="lp-note">
          Already have one? <Link to="/login">Log in</Link>
        </p>
      </div>
    </section>
  );
}
