import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScrollTrigger } from 'gsap/ScrollTrigger';
import LandingPage from '../src/pages/LandingPage';

function renderStatic() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion: reduce'),
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
  return render(
    <MemoryRouter>
      <LandingPage sceneFactory={async () => null} />
    </MemoryRouter>,
  );
}

describe('landing sections: works with and export targets', () => {
  beforeEach(() => renderStatic());
  afterEach(() => {
    vi.unstubAllGlobals();
    ScrollTrigger.killAll();
  });

  it('names Google Meet, Microsoft Teams and Zoom with real marks and says no bot joins', () => {
    const section = screen.getByTestId('beat-works');
    const tabs = within(within(section).getByRole('list', { name: 'Supported meeting apps' })).getAllByRole('listitem');
    expect(tabs.map((li) => li.querySelector('.lp-tab__name')?.textContent)).toEqual(['Google Meet', 'Microsoft Teams', 'Zoom (web)']);
    for (const li of tabs) expect(li.querySelector('img')?.getAttribute('src')).toMatch(/svg/);
    expect(section.textContent).toMatch(/Chrome or Edge/);
    expect(section.textContent).toMatch(/No bot joins the call/);
  });

  it('says Minuvo works both as a Chrome extension and right in the browser', () => {
    const section = screen.getByTestId('beat-works');
    const modes = within(within(section).getByRole('list', { name: 'Two ways to use Minuvo' })).getAllByRole('listitem');
    expect(modes.map((li) => li.querySelector('strong')?.textContent)).toEqual(['As a Chrome extension', 'Right in your browser']);
    expect(modes[0]?.textContent).toMatch(/side panel/);
    expect(modes[1]?.textContent).toMatch(/pick the meeting tab/);
  });

  it('shows four export targets with honest copy and no sync claims', () => {
    const section = screen.getByTestId('beat-export');
    const items = within(within(section).getByRole('list', { name: 'Export options' })).getAllByRole('listitem');
    expect(items.map((li) => li.querySelector('h3')?.textContent)).toEqual(['PDF', 'Markdown', 'Notion', 'NotebookLM']);
    expect(section.textContent).toMatch(/paste them into a page/);
    expect(section.textContent).toMatch(/add it as a source/);
    expect(section.textContent?.toLowerCase()).not.toMatch(/sync|integration|connect/);
  });

  it('uses no em dashes in the new sections', () => {
    for (const id of ['beat-works', 'beat-export']) expect(screen.getByTestId(id).textContent).not.toContain(String.fromCharCode(0x2014));
  });
});
