import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import { Logo } from '../../components/Logo';
import PillNav, { type PillNavItem, type PillNavLinkProps } from '../../components/pill-nav/PillNav';
import '../../components/components.css';
import { jumpToSection } from '../jump';

export const NAV_LINKS = [
  { label: 'Features', href: '#features' },
  { label: 'Works with', href: '#works-with' },
  { label: 'Export', href: '#export' },
] as const;

const NAV_ITEMS: PillNavItem[] = [
  ...NAV_LINKS,
  { label: 'Log in', href: '/login' },
  { label: 'Sign up', href: '/signup', variant: 'primary' },
];
const SECTION_IDS = NAV_LINKS.map((l) => l.href.slice(1));

/** Anchors stay plain links (the jump is handled on click); paths go through the router. */
function NavLink({ href, children, ...rest }: PillNavLinkProps) {
  if (href.startsWith('#')) {
    return (
      <a href={href} {...rest}>
        {children}
      </a>
    );
  }
  return (
    <Link to={href} {...rest}>
      {children}
    </Link>
  );
}

/** Href of the section crossing the middle band of the viewport, or '' over the hero and the close band. */
function useActiveSection(): [string, (href: string) => void] {
  const [active, setActive] = useState('');
  useEffect(() => {
    if (typeof IntersectionObserver === 'undefined') return undefined;
    const visible = new Set<string>();
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (entry.isIntersecting) visible.add(entry.target.id);
          else visible.delete(entry.target.id);
        }
        const current = SECTION_IDS.filter((id) => visible.has(id)).pop();
        setActive(current ? '#' + current : '');
      },
      { rootMargin: '-45% 0px -50% 0px' },
    );
    for (const id of SECTION_IDS) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);
  return [active, setActive];
}

/** Fixed, floating pill nav over the hero: logo left, item pill (with Sign up as the last item) right. */
export default function LandingNav() {
  const [activeHref, setActiveHref] = useActiveSection();
  const headerRef = useRef<HTMLElement>(null);
  // Jump straight to the section (no smooth scroll through the scrubbed scenes).
  const jump = (item: PillNavItem, _index: number, event: { preventDefault: () => void }) => {
    const href = item.href;
    if (!href || !href.startsWith('#')) return;
    const fadeRoot = headerRef.current?.closest<HTMLElement>('main') ?? null;
    const done = jumpToSection(href, fadeRoot);
    if (!done) return;
    event.preventDefault();
    setActiveHref(href);
  };
  return (
    <header ref={headerRef} className="lp-nav">
      <div className="lp-nav__inner">
        <div className="lp-nav__pill">
          <PillNav
            logo={<Logo size={24} wordmark={false} />}
            logoAlt="Minuvo home"
            logoHref="/"
            items={NAV_ITEMS}
            activeHref={activeHref}
            onItemClick={jump}
            linkComponent={NavLink}
            theme="ember"
            layout="split"
            itemStyle="pill"
            hoverEffect="fill"
            indicator="dot"
            surface="glass"
            size="md"
            bounce={0.3}
            stretch={0.5}
            collapse="auto"
            ariaLabel="Sections"
            intro
          />
        </div>
      </div>
    </header>
  );
}
