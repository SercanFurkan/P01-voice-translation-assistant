/**
 * Tells the render loop when drawing is worthwhile: only while the target is on screen
 * and the tab is visible. Without IntersectionObserver it assumes "on screen".
 */
export interface RenderGate {
  readonly active: boolean;
  dispose(): void;
}

/**
 * Minimum visible share of the target before drawing. A thin strip of the full-screen scene (for
 * example under the nav after a jump to the next section) is not worth a full WebGL frame.
 */
export const MIN_VISIBLE_RATIO = 0.12;

export function createRenderGate(target: Element, onChange: (active: boolean) => void): RenderGate {
  let onScreen = typeof IntersectionObserver === 'undefined';
  let tabVisible = !document.hidden;
  let last = false;

  const emit = () => {
    const next = onScreen && tabVisible;
    if (next !== last) {
      last = next;
      onChange(next);
    }
  };
  const onVisibility = () => {
    tabVisible = !document.hidden;
    emit();
  };

  let observer: IntersectionObserver | null = null;
  if (typeof IntersectionObserver !== 'undefined') {
    observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) {
        onScreen = entry.isIntersecting && (entry.intersectionRatio ?? 1) >= MIN_VISIBLE_RATIO;
        emit();
      }
    }, { threshold: [0, MIN_VISIBLE_RATIO, 0.5, 1] });
    observer.observe(target);
  }
  document.addEventListener('visibilitychange', onVisibility);
  emit();

  return {
    get active() {
      return last;
    },
    dispose() {
      observer?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
    },
  };
}
