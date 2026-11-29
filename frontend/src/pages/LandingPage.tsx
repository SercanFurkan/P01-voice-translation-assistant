import { useCallback, useRef, useState } from 'react';
import '../landing/landing.css';
import '../landing/landing-close.css';
import Close from '../landing/sections/Close';
import ExportAnywhere from '../landing/sections/ExportAnywhere';
import Features from '../landing/sections/Features';
import LandingNav from '../landing/sections/LandingNav';
import Footer from '../landing/sections/Footer';
import Stage from '../landing/sections/Stage';
import WorksWith from '../landing/sections/WorksWith';
import { loadScene } from '../landing/scene/load-scene';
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
  const [mode, setMode] = useState<LandingMode>(() => (prefersReducedMotion() ? 'static' : 'story'));
  const fallback = useCallback(() => setMode('static'), []);
  useLandingStory({ rootRef, canvasRef, mode, factory: sceneFactory, onFallback: fallback });

  return (
    <main className="lp" ref={rootRef} data-motion={mode}>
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
