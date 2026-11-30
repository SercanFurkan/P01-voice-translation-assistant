import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { mediaMatches, STAGE_TOO_SHORT_QUERY } from './stage-layout';

/** A direct child of the page (stage, features, ...) and how far through it the viewport top is. */
interface Anchor {
  index: number;
  progress: number;
}

function readAnchor(root: HTMLElement): Anchor | null {
  for (const [index, el] of Array.from(root.children).entries()) {
    const { top, bottom, height } = el.getBoundingClientRect();
    if (height > 0 && top <= 0 && bottom > 0 && getComputedStyle(el).position !== 'fixed') {
      return { index, progress: -top / height };
    }
  }
  return null;
}

/**
 * True when the viewport is too short for the pinned story (phone landscape, heavy zoom). When it
 * flips, the sections change height a lot, so the reader is kept at the same place in the same section.
 */
export function useStageTooShort(rootRef: RefObject<HTMLElement | null>): boolean {
  const [tooShort, setTooShort] = useState(() => mediaMatches(STAGE_TOO_SHORT_QUERY));
  const shown = useRef(tooShort);
  // Tracked while scrolling: at resize time the old layout (vh based) has already been reflowed.
  const anchor = useRef<Anchor | null>(null);

  useEffect(() => {
    let width = window.innerWidth;
    let raf = 0;
    const onScroll = () => {
      if (raf) return;
      raf = requestAnimationFrame(() => {
        raf = 0;
        if (rootRef.current && window.innerWidth === width) anchor.current = readAnchor(rootRef.current);
      });
    };
    const onResize = () => {
      const widthChanged = window.innerWidth !== width;
      width = window.innerWidth;
      // On touch screens a height-only change is the address bar or the keyboard, not a rotation.
      if (!widthChanged && mediaMatches('(pointer: coarse)')) return;
      setTooShort(mediaMatches(STAGE_TOO_SHORT_QUERY));
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    };
  }, [rootRef]);

  useLayoutEffect(() => {
    if (shown.current === tooShort) return;
    shown.current = tooShort;
    const saved = anchor.current;
    const el = saved ? rootRef.current?.children[saved.index] : undefined;
    if (!saved || !el) return;
    const { top, height } = el.getBoundingClientRect();
    window.scrollTo({ top: window.scrollY + top + height * saved.progress, left: 0, behavior: 'instant' as ScrollBehavior });
  }, [tooShort, rootRef]);

  return tooShort;
}
