import { render, screen, within } from '@testing-library/react';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import LandingPage from '../src/pages/LandingPage';

function stubMatchMedia(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion: reduce') ? reduce : !reduce && query.includes('no-preference'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

function renderLanding() {
  return render(
    <MemoryRouter>
      <LandingPage />
    </MemoryRouter>,
  );
}

describe('LandingPage', () => {
  beforeEach(() => stubMatchMedia(true));
  afterEach(() => {
    vi.unstubAllGlobals();
    ScrollTrigger.killAll();
  });

  it('renders the six beats with their headings', () => {
    renderLanding();
    expect(
      screen.getByRole('heading', { level: 1, name: 'Speak Turkish. Read English. Leave with the decisions.' }),
    ).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Half the room missed what was decided.' })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Original first/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Three steps/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: /Notes you did not have to take/ })).toBeTruthy();
    expect(screen.getByRole('heading', { name: 'Your next meeting, written down.' })).toBeTruthy();
  });

  it('links sign up and log in to their routes', () => {
    renderLanding();
    const hero = screen.getByTestId('beat-hero');
    expect(within(hero).getByRole('link', { name: 'Sign up' }).getAttribute('href')).toBe('/signup');
    expect(within(hero).getByRole('link', { name: 'Log in' }).getAttribute('href')).toBe('/login');
    const close = screen.getByTestId('beat-close');
    expect(within(close).getByRole('link', { name: 'Create your account' }).getAttribute('href')).toBe('/signup');
  });

  it('shows the sample transcript, steps and note cards', () => {
    renderLanding();
    expect(screen.getAllByText('Taslağı cuma günü gözden geçirelim.').length).toBeGreaterThan(0);
    expect(screen.getAllByText("Let's review the draft on Friday.").length).toBeGreaterThan(0);
    for (const step of ['Choose languages', 'Share the meeting tab', 'Read live']) {
      expect(screen.getByText(step)).toBeTruthy();
    }
    for (const card of ['Summary', 'Decisions', 'Action items']) {
      expect(screen.getByRole('heading', { name: card })).toBeTruthy();
    }
    expect(screen.getByText('Download .md')).toBeTruthy();
    expect(screen.getByText('≤ 3 s')).toBeTruthy();
  });

  it('uses no em dashes in copy', () => {
    const { container } = renderLanding();
    expect(container.textContent).not.toContain('—');
  });

  it('creates no ScrollTrigger and hides nothing under reduced motion', () => {
    stubMatchMedia(true);
    const { container } = renderLanding();
    expect(ScrollTrigger.getAll()).toHaveLength(0);
    expect(container.querySelector('[data-story-root]')?.getAttribute('data-motion')).toBe('static');
    const hidden = Array.from(container.querySelectorAll<HTMLElement>('[data-story]')).filter(
      (el) => el.style.opacity === '0' || el.style.visibility === 'hidden',
    );
    expect(hidden).toHaveLength(0);
  });

  it('creates ScrollTriggers with motion allowed and kills them on unmount', () => {
    stubMatchMedia(false);
    const { unmount } = renderLanding();
    expect(ScrollTrigger.getAll().length).toBeGreaterThan(0);
    unmount();
    expect(ScrollTrigger.getAll()).toHaveLength(0);
  });
});
