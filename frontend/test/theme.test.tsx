import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeSwitch } from '../src/ui/ThemeSwitch';
import {
  applyTheme,
  loadThemePreference,
  resolveTheme,
  saveThemePreference,
  THEME_STORAGE_KEY,
} from '../src/ui/theme';
import { useTheme } from '../src/ui/use-theme';

function Harness() {
  const { preference, setPreference } = useTheme();
  return <ThemeSwitch value={preference} onChange={setPreference} />;
}

function stubMatchMedia(initialDark: boolean) {
  let listener: (() => void) | null = null;
  const query = {
    matches: initialDark,
    addEventListener: (_: string, fn: () => void) => { listener = fn; },
    removeEventListener: () => { listener = null; },
  };
  vi.stubGlobal('matchMedia', () => query);
  return {
    setDark(value: boolean) {
      query.matches = value;
      listener?.();
    },
    hasListener: () => listener !== null,
  };
}

describe('theme helpers', () => {
  it('falls back to system for missing, invalid or unreadable storage', () => {
    expect(loadThemePreference({ getItem: () => null })).toBe('system');
    expect(loadThemePreference({ getItem: () => 'purple' })).toBe('system');
    expect(loadThemePreference({ getItem: () => { throw new Error('denied'); } })).toBe('system');
    expect(loadThemePreference(null)).toBe('system');
    expect(loadThemePreference({ getItem: () => 'dark' })).toBe('dark');
  });

  it('does not throw when storage rejects writes', () => {
    expect(() => saveThemePreference('dark', { setItem: () => { throw new Error('quota'); } })).not.toThrow();
    expect(() => saveThemePreference('dark', null)).not.toThrow();
  });

  it('resolves system to the OS preference and explicit choices to themselves', () => {
    expect(resolveTheme('system', true)).toBe('dark');
    expect(resolveTheme('system', false)).toBe('light');
    expect(resolveTheme('light', true)).toBe('light');
    expect(resolveTheme('dark', false)).toBe('dark');
  });

  it('sets data-theme on the root element', () => {
    applyTheme('dark');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });
});

describe('ThemeSwitch', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-theme');
  });
  afterEach(() => vi.unstubAllGlobals());

  it('applies the system theme at start and follows OS changes', () => {
    const media = stubMatchMedia(false);
    render(<Harness />);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    media.setDark(true);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
  });

  it('persists an explicit choice and stops following the OS', () => {
    const media = stubMatchMedia(false);
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Görünüm' }));
    fireEvent.click(screen.getByRole('radio', { name: 'Koyu' }));
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(media.hasListener()).toBe(false);
  });

  it('restores a stored preference on mount', () => {
    stubMatchMedia(true);
    localStorage.setItem(THEME_STORAGE_KEY, 'light');
    render(<Harness />);
    expect(document.documentElement.getAttribute('data-theme')).toBe('light');
    fireEvent.click(screen.getByRole('button', { name: 'Görünüm' }));
    expect((screen.getByRole('radio', { name: 'Açık' }) as HTMLInputElement).checked).toBe(true);
  });

  it('closes on Escape and returns focus to the trigger', () => {
    stubMatchMedia(false);
    render(<Harness />);
    const trigger = screen.getByRole('button', { name: 'Görünüm' });
    fireEvent.click(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    fireEvent.keyDown(screen.getByRole('radiogroup'), { key: 'Escape' });
    expect(screen.queryByRole('radiogroup')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });
});
