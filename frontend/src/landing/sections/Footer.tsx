import { Link } from 'react-router';

export default function Footer() {
  return (
    <footer className="lp-footer">
      <p className="lp-brand">
        <span className="lp-mark" aria-hidden="true" />
        Minuvo
      </p>
      <nav aria-label="Footer">
        <Link to="/login">Log in</Link>
        <Link to="/signup">Sign up</Link>
      </nav>
    </footer>
  );
}
