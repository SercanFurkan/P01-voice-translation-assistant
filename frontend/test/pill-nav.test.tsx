import type { ReactNode } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import PillNav, { type PillNavItem } from '../src/components/pill-nav/PillNav';

const ITEMS: PillNavItem[] = [
  { label: 'Features', href: '#features' },
  { label: 'Export', href: '#export' },
  { label: 'Log in', href: '/login' },
];

function stubReduced(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: reduce && query.includes('prefers-reduced-motion'),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function installAnimate(animate: unknown) {
  Object.defineProperty(HTMLElement.prototype, 'animate', { value: animate, configurable: true, writable: true });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  Reflect.deleteProperty(HTMLElement.prototype, 'animate');
});

describe('PillNav', () => {
  it('renders the items as links inside a labelled nav', () => {
    render(<PillNav items={ITEMS} ariaLabel="Sections" theme="ember" />);
    const nav = within(screen.getByRole('navigation', { name: 'Sections' }));
    expect(nav.getAllByRole('link').map((a) => a.getAttribute('href'))).toEqual(['#features', '#export', '/login']);
    expect(nav.getByRole('link', { name: 'Features' })).toBeTruthy();
  });

  it('marks the item matching activeHref with aria-current and follows changes', () => {
    const { rerender } = render(<PillNav items={ITEMS} activeHref="#export" />);
    expect(screen.getByRole('link', { name: 'Export' }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('link', { name: 'Features' }).getAttribute('aria-current')).toBeNull();
    rerender(<PillNav items={ITEMS} activeHref="#features" />);
    expect(screen.getByRole('link', { name: 'Features' }).getAttribute('aria-current')).toBe('page');
    rerender(<PillNav items={ITEMS} activeHref="" />);
    expect(screen.queryByRole('link', { current: 'page' })).toBeNull();
  });

  it('marks a primary item with data-variant in the bar and in the panel', () => {
    stubReduced(true);
    const items: PillNavItem[] = [...ITEMS, { label: 'Sign up', href: '/signup', variant: 'primary' }];
    const { unmount } = render(<PillNav items={items} activeHref="#export" />);
    expect(screen.getByRole('link', { name: 'Sign up' }).getAttribute('data-variant')).toBe('primary');
    expect(screen.getByRole('link', { name: 'Export' }).getAttribute('data-variant')).toBeNull();
    unmount();
    render(<PillNav items={items} collapse="always" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    expect(screen.getByRole('link', { name: 'Sign up' }).getAttribute('data-variant')).toBe('primary');
  });

  it('calls onItemClick with the item and index', () => {
    const onItemClick = vi.fn();
    render(<PillNav items={ITEMS} activeHref="" onItemClick={onItemClick} />);
    fireEvent.click(screen.getByRole('link', { name: 'Export' }));
    expect(onItemClick.mock.calls[0]?.[0]).toEqual(ITEMS[1]);
    expect(onItemClick.mock.calls[0]?.[1]).toBe(1);
  });

  it('renders a custom link component with href', () => {
    const Custom = ({ href, children, ...rest }: { href: string; children?: ReactNode }) => (
      <a data-custom="yes" href={href} {...rest}>
        {children}
      </a>
    );
    render(<PillNav items={ITEMS} linkComponent={Custom} />);
    expect(screen.getByRole('link', { name: 'Export' }).getAttribute('data-custom')).toBe('yes');
  });

  it('opens the burger panel and closes it with Escape', () => {
    stubReduced(true);
    render(<PillNav items={ITEMS} collapse="always" ariaLabel="Sections" />);
    const toggle = screen.getByRole('button', { name: 'Open menu' });
    expect(toggle.getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Export' })).toBeNull();
    fireEvent.click(toggle);
    expect(screen.getByRole('button', { name: 'Close menu' }).getAttribute('aria-expanded')).toBe('true');
    expect(screen.getByRole('link', { name: 'Export' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.getByRole('button', { name: 'Open menu' }).getAttribute('aria-expanded')).toBe('false');
    expect(screen.queryByRole('link', { name: 'Export' })).toBeNull();
  });

  it('closes the panel after choosing a row', () => {
    stubReduced(true);
    const onMenuToggle = vi.fn();
    render(<PillNav items={ITEMS} collapse="always" onMenuToggle={onMenuToggle} />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.click(screen.getByRole('link', { name: 'Features' }));
    expect(onMenuToggle.mock.calls.map((c) => c[0])).toEqual([true, false]);
    expect(screen.getByRole('button', { name: 'Open menu' })).toBeTruthy();
  });

  it('makes no WAAPI calls under reduced motion', () => {
    stubReduced(true);
    const animate = vi.fn();
    installAnimate(animate);
    const { unmount } = render(<PillNav items={ITEMS} collapse="always" intro />);
    fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    unmount();
    render(<PillNav items={ITEMS} intro activeHref="#export" />);
    expect(animate).not.toHaveBeenCalled();
  });

  it('plays the intro with WAAPI when motion is allowed', () => {
    stubReduced(false);
    const animate = vi.fn(() => ({ cancel: () => {}, onfinish: null }));
    installAnimate(animate);
    render(<PillNav items={ITEMS} logo={<span>m</span>} intro />);
    expect(animate).toHaveBeenCalled();
  });

  it('survives environments without animate, ResizeObserver, matchMedia and document.fonts', () => {
    vi.stubGlobal('matchMedia', undefined);
    vi.stubGlobal('ResizeObserver', undefined);
    expect(() => {
      const { unmount } = render(<PillNav items={ITEMS} logo={<span>m</span>} activeHref="#export" collapse="always" />);
      act(() => {
        fireEvent.click(screen.getByRole('button', { name: 'Open menu' }));
      });
      unmount();
    }).not.toThrow();
  });
});
