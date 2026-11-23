import { useCallback, useEffect, useState } from 'react';
import {
  applyTheme,
  loadThemePreference,
  resolveTheme,
  saveThemePreference,
  type ThemePreference,
} from './theme';

/** Theme preference with persistence; keeps `data-theme` on <html> in sync and follows OS changes in "system". */
export function useTheme(): { preference: ThemePreference; setPreference: (next: ThemePreference) => void } {
  const [preference, setPreferenceState] = useState<ThemePreference>(() => loadThemePreference());

  useEffect(() => {
    applyTheme(resolveTheme(preference));
    if (preference !== 'system' || typeof matchMedia !== 'function') return;
    let query: MediaQueryList;
    try {
      query = matchMedia('(prefers-color-scheme: dark)');
    } catch {
      return;
    }
    const onChange = () => applyTheme(resolveTheme('system', query.matches));
    query.addEventListener?.('change', onChange);
    return () => query.removeEventListener?.('change', onChange);
  }, [preference]);

  const setPreference = useCallback((next: ThemePreference) => {
    saveThemePreference(next);
    setPreferenceState(next);
  }, []);

  return { preference, setPreference };
}
