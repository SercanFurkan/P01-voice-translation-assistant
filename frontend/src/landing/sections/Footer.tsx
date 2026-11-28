import { Link } from 'react-router';
import { Logo } from '../../components/Logo';

export default function Footer() {
  return (
    <footer className="lp-footer">
      <Logo className="lp-brand" />
      <nav aria-label="Footer">
        <Link to="/login">Log in</Link>
        <Link to="/signup">Sign up</Link>
      </nav>
    </footer>
  );
}
