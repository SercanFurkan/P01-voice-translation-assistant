import { useCallback, useEffect, useState } from 'react';
import { loadLiveNotesPanel, saveLiveNotesPanel } from '../../state/settings';

const TEXT_SIZE_KEY = 'minuvo.textSize';

function storage(): Storage | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

/** Large text for the transcript, remembered in this browser. */
export function useTextSize(): { large: boolean; toggle(): void } {
  const [large, setLarge] = useState(() => {
    try {
      return storage()?.getItem(TEXT_SIZE_KEY) === 'large';
    } catch {
      return false;
    }
  });
  const toggle = useCallback(() => {
    setLarge((current) => {
      const next = !current;
      try {
        storage()?.setItem(TEXT_SIZE_KEY, next ? 'large' : 'normal');
      } catch {
        /* convenience only */
      }
      return next;
    });
  }, []);
  return { large, toggle };
}

/** Tracks a CSS media query (false where matchMedia is missing). */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof matchMedia === 'function' ? matchMedia(query).matches : false,
  );
  useEffect(() => {
    if (typeof matchMedia !== 'function') return;
    const list = matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener?.('change', update);
    return () => list.removeEventListener?.('change', update);
  }, [query]);
  return matches;
}

/**
 * Live notes panel visibility. On wide screens it defaults to open (and the choice is remembered);
 * on narrow screens it starts closed to leave the room to the transcript.
 */
export function useLiveNotesPanel(wide: boolean): { open: boolean; toggle(): void } {
  const [open, setOpen] = useState(() => wide && loadLiveNotesPanel());
  const toggle = useCallback(() => {
    setOpen((current) => {
      const next = !current;
      if (wide) saveLiveNotesPanel(next);
      return next;
    });
  }, [wide]);
  return { open, toggle };
}
