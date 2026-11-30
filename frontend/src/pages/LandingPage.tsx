import { useCallback, useEffect, useRef, useState, type MouseEvent } from 'react';
import '../landing/landing.css';
import '../landing/landing-close.css';
import Close from '../landing/sections/Close';
import ExportAnywhere from '../landing/sections/ExportAnywhere';
import Features from '../landing/sections/Features';
import LandingNav from '../landing/sections/LandingNav';
import Footer from '../landing/sections/Footer';
import Stage from '../landing/sections/Stage';
import WorksWith from '../landing/sections/WorksWith';
import { jumpToSection } from '../landing/jump';
import { loadScene } from '../landing/scene/load-scene';
import { useStageTooShort } from '../landing/use-stage-too-short';
import type { SceneFactory } from '../landing/types';
import { useLandingStory, type LandingMode } from '../landing/use-landing-story';

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

interface LandingPageProps {
  /** Injected in tests. Defaults to the lazy three.js scene. */
  sceneFactory?: SceneFactory;
}

export default function LandingPage({ sceneFactory = loadScene }: LandingPageProps) {
  const rootRef = useRef<HTMLElement>(null);
  const canvasRef = useRef<HTMLDivElement>(null);
  const [unavailable, setUnavailable] = useState(prefersReducedMotion);
  const fallback = useCallback(() => setUnavailable(true), []);
  const tooShort = useStageTooShort(rootRef);
  const mode: LandingMode = unavailable || tooShort ? 'static' : 'story';
  useLandingStory({ rootRef, canvasRef, mode, factory: sceneFactory, onFallback: fallback });

  // Opened with a section hash (/#export): same instant jump, scenes before it settled. Runs after
  // the story effects (layout effects) have registered their settlers.
  useEffect(() => {
    const hash = window.location.hash;
    if (hash.length > 1) jumpToSection(hash, null);
  }, []);

  // In-page anchors (footer and any other '#' link) jump instead of scrolling through the scenes.
  const onClick = useCallback((event: MouseEvent<HTMLElement>) => {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey) return;
    const anchor = (event.target as Element).closest?.('a[href^="#"]');
    const href = anchor?.getAttribute('href');
    if (!href || !jumpToSection(href, rootRef.current)) return;
    event.preventDefault();
  }, []);

  return (
    <main className="lp" ref={rootRef} data-motion={mode} onClick={onClick}>
      <LandingNav />
      <Stage ref={canvasRef} story={mode === 'story'} />
      <div id="features">
        <Features />
      </div>
      <div id="works-with">
        <WorksWith />
      </div>
      <div id="export">
        <ExportAnywhere />
      </div>
      <Close />
      <Footer />
    </main>
  );
}
