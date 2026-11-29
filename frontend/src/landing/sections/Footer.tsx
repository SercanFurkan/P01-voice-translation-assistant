import { Link } from 'react-router';
import { Logo } from '../../components/Logo';

const PRODUCT = [
  { label: 'Features', href: '#features' },
  { label: 'Languages', href: '#features' },
  { label: 'Export', href: '#export' },
];
const WORKS_WITH = ['Google Meet', 'Microsoft Teams', 'Zoom web'];

export default function Footer() {
  return (
    <footer className="lp-footer">
      <div className="lp-footer__grid">
        <div className="lp-footer__about">
          <Logo className="lp-brand" />
          <p>Live translation and meeting notes in 10 languages.</p>
        </div>
        <nav aria-label="Product">
          <h2>Product</h2>
          <ul>
            {PRODUCT.map((l) => (
              <li key={l.label}>
                <a href={l.href}>{l.label}</a>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label="Works with">
          <h2>Works with</h2>
          <ul>
            {WORKS_WITH.map((n) => (
              <li key={n}>
                <a href="#works-with">{n}</a>
              </li>
            ))}
          </ul>
        </nav>
        <nav aria-label="Account">
          <h2>Account</h2>
          <ul>
            <li>
              <Link to="/login">Log in</Link>
            </li>
            <li>
              <Link to="/signup">Sign up</Link>
            </li>
          </ul>
        </nav>
      </div>
      <div className="lp-footer__bottom">
        <span>© 2026 Minuvo</span>
        <span>Made for live multilingual meetings</span>
      </div>
    </footer>
  );
}
