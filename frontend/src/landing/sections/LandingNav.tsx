import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Logo } from '../../components/Logo';
import '../../components/components.css';

export const NAV_LINKS = [
  { label: 'Features', href: '#features' },
  { label: 'Works with', href: '#works-with' },
  { label: 'Export', href: '#export' },
] as const;

/** Transparent over the hero, frosted glass once the visitor scrolls past it. */
export default function LandingNav() {
  const [solid, setSolid] = useState(false);
  useEffect(() => {
    const update = () => setSolid(window.scrollY > window.innerHeight * 0.7);
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, []);

  return (
    <header className="lp-nav" data-solid={solid ? 'true' : 'false'}>
      <div className="lp-nav__inner">
        <Link to="/" className="lp-nav__brand" aria-label="Minuvo home">
          <Logo className="lp-brand" />
        </Link>
        <nav className="lp-nav__links" aria-label="Sections">
          {NAV_LINKS.map((l) => (
            <a key={l.href} href={l.href}>
              {l.label}
            </a>
          ))}
        </nav>
        <div className="lp-nav__auth">
          <Link className="lp-nav__login" to="/login">
            Log in
          </Link>
          <Link className="mn-button" data-variant="primary" data-size="md" to="/signup">
            Sign up
          </Link>
        </div>
      </div>
    </header>
  );
}
