import { useLayoutEffect, type RefObject } from 'react';

/** CSS custom property that carries the floating dock's rendered height (falls back to --dock-h). */
export const DOCK_HEIGHT_VAR = '--dock-block';

/**
 * Publishes the rendered height of the floating dock as a CSS custom property on `host`.
 * The dock wraps to two rows when it is narrow (e.g. beside the docked notes panel), so the
 * transcript's bottom clearance and the jump button must follow its real height, not a token.
 */
export function useDockHeight(host: RefObject<HTMLElement | null>, dock: RefObject<HTMLElement | null>, active: boolean): void {
  useLayoutEffect(() => {
    const hostEl = host.current;
    const dockEl = dock.current;
    if (!active || !hostEl || !dockEl) return;
    const publish = () => {
      const height = dockEl.getBoundingClientRect().height;
      if (height > 0) hostEl.style.setProperty(DOCK_HEIGHT_VAR, `${Math.ceil(height)}px`);
      else hostEl.style.removeProperty(DOCK_HEIGHT_VAR);
    };
    publish();
    if (typeof ResizeObserver === 'undefined') return () => hostEl.style.removeProperty(DOCK_HEIGHT_VAR);
    const observer = new ResizeObserver(publish);
    observer.observe(dockEl);
    return () => {
      observer.disconnect();
      hostEl.style.removeProperty(DOCK_HEIGHT_VAR);
    };
  }, [host, dock, active]);
}
