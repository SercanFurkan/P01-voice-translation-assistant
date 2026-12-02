/*
 * ReflectiveCard: a WebGL2 brushed-metal plate that tilts toward the cursor, with a sweeping light band
 * and a glare that follows the pointer.
 * Ported to TypeScript from React Bits (https://reactbits.dev), ReflectiveCard. React Bits, see reactbits.dev for licence.
 * Changes from the original: children only (no default badge/name/footer), no video/webcam inputs,
 * DPR capped at 1.5, and a static CSS fallback when WebGL2 is missing or the user prefers reduced motion.
 */
import { memo, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPlateRenderer, type PlateSettings } from './plate-renderer';
import './ReflectiveCard.css';

const THEMES = {
  dark: {
    '--rc-base': '#1d1c22',
    '--rc-shadow': '0 22px 44px -20px rgba(0, 0, 0, 0.8), 0 6px 16px -8px rgba(0, 0, 0, 0.5)',
    '--rc-ink': '#f4f4f5',
    '--rc-muted': 'rgba(244, 244, 245, 0.6)',
    '--rc-rim': 'rgba(255, 255, 255, 0.07)',
    '--rc-rim-highlight': 'rgba(255, 255, 255, 0.1)',
  },
  light: {
    '--rc-base': '#e7e7ea',
    '--rc-shadow': '0 22px 44px -22px rgba(24, 24, 27, 0.3), 0 6px 16px -10px rgba(24, 24, 27, 0.16)',
    '--rc-ink': '#18181b',
    '--rc-muted': 'rgba(24, 24, 27, 0.6)',
    '--rc-rim': 'rgba(24, 24, 27, 0.08)',
    '--rc-rim-highlight': 'rgba(255, 255, 255, 0.8)',
  },
} as const;

const INTRO_MS = 1400;
/** Dispatched on the card root to finish its entrance at once (see landing/card-motion.ts). */
const SETTLE_EVENT = 'reflective-card:settle';
const MAX_DPR = 1.5;

export interface ReflectiveCardProps {
  children?: ReactNode;
  theme?: 'dark' | 'light';
  tint?: string;
  metalness?: number;
  roughness?: number;
  blurStrength?: number;
  grayscale?: number;
  warp?: number;
  warpScale?: number;
  shine?: number;
  bevel?: number;
  glare?: number;
  enableTilt?: boolean;
  tiltStrength?: number;
  intro?: boolean;
  width?: number | string;
  height?: number | string;
  radius?: number;
  className?: string;
  style?: CSSProperties;
}

interface Spring {
  p: number;
  v: number;
  target: number;
}

type Rgb = [number, number, number];

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const toPx = (value: number | string) => (typeof value === 'number' ? `${value}px` : value);

function parseColor(value: string): Rgb {
  const text = value.trim();
  const hex = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(text);
  if (hex && hex[1]) {
    const full = hex[1].length === 3 ? hex[1].replace(/./g, (digit) => digit + digit) : hex[1];
    const channel = (index: number) => parseInt(full.slice(index, index + 2), 16) / 255;
    return [channel(0), channel(2), channel(4)];
  }
  const rgb = /^rgba?\(\s*([\d.]+)[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(text);
  if (rgb) return [1, 2, 3].map((i) => clamp(parseFloat(rgb[i] ?? '255') / 255, 0, 1)) as Rgb;
  return [1, 1, 1];
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Cheap pre-check that avoids touching canvas in environments without WebGL2 (jsdom, happy-dom, old browsers). */
function canTryWebgl(): boolean {
  return typeof window !== 'undefined' && typeof WebGL2RenderingContext !== 'undefined' && !prefersReducedMotion();
}

const ReflectiveCard = ({
  children,
  theme = 'dark',
  tint = '#ffffff',
  metalness = 1,
  roughness = 0.3,
  blurStrength = 6,
  grayscale = 1,
  warp = 0.6,
  warpScale = 1,
  shine = 1,
  bevel = 3,
  glare = 0.5,
  enableTilt = true,
  tiltStrength = 12,
  intro = true,
  width = 320,
  height = 500,
  radius = 24,
  className = '',
  style,
}: ReflectiveCardProps) => {
  const rootRef = useRef<HTMLDivElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const wakeRef = useRef<(() => void) | null>(null);
  const [generation, setGeneration] = useState(0);
  const [mode, setMode] = useState<'gl' | 'static'>(() => (canTryWebgl() ? 'gl' : 'static'));

  const palette = theme === 'light' ? 'light' : 'dark';
  const settings: PlateSettings & { glare: number; enableTilt: boolean; tiltStrength: number; intro: boolean } = {
    tint: parseColor(tint).map((channel) => Math.pow(channel, 2.2)) as Rgb,
    metalness: clamp(metalness, 0, 1),
    roughness: clamp(roughness, 0, 1),
    blurStrength: clamp(blurStrength, 0, 40),
    grayscale: clamp(grayscale, 0, 1),
    warp: clamp(warp, 0, 2),
    warpScale: clamp(warpScale, 0.2, 4),
    shine: clamp(shine, 0, 3),
    bevel: clamp(bevel, 0, 16),
    glare: clamp(glare, 0, 1),
    enableTilt,
    tiltStrength: clamp(tiltStrength, 0, 30),
    radius: Math.max(0, radius),
    theme: palette === 'light' ? 1 : 0,
    intro,
  };
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    wakeRef.current?.();
  });

  // Hide the card before first paint so the intro can fade it in once it is on screen.
  useLayoutEffect(() => {
    const root = rootRef.current;
    if (!root || mode !== 'gl' || !settingsRef.current.intro) return;
    root.style.setProperty('--rc-presence', '0');
    root.style.setProperty('--rc-lift', '14px');
  }, [mode]);

  useEffect(() => {
    if (mode !== 'gl') return;
    const root = rootRef.current;
    const body = bodyRef.current;
    const canvas = canvasRef.current;
    if (!root || !body || !canvas) return;

    const renderer = createPlateRenderer(canvas);
    if (!renderer || typeof ResizeObserver === 'undefined' || typeof IntersectionObserver === 'undefined') {
      renderer?.dispose();
      root.style.removeProperty('--rc-presence');
      root.style.removeProperty('--rc-lift');
      setMode('static');
      return;
    }

    const x: Spring = { p: 0, v: 0, target: 0 };
    const y: Spring = { p: 0, v: 0, target: 0 };
    const light = { p: 0, target: 0 };
    const pointer = { x: 0, y: 0 };
    const size = { width: body.offsetWidth, height: body.offsetHeight, scale: 1 };
    let presence = 1;
    let presenceStart = 0;
    let introPending = settingsRef.current.intro && generation === 0;
    let slowUntil = 0;
    let touchId: number | null = null;
    let raf = 0;
    let last = 0;
    let visible = false;
    let pageVisible = document.visibilityState !== 'hidden';
    let lost = false;
    let resizePending = false;

    const write = () => {
      const { enableTilt: tiltOn, tiltStrength: strength } = settingsRef.current;
      const angle = tiltOn ? strength : 0;
      const s = root.style;
      s.setProperty('--rc-rotate-x', `${(y.p * angle).toFixed(3)}deg`);
      s.setProperty('--rc-rotate-y', `${(-x.p * angle).toFixed(3)}deg`);
      const eased = 1 - Math.pow(1 - presence, 3);
      s.setProperty('--rc-presence', eased.toFixed(4));
      s.setProperty('--rc-lift', `${((1 - eased) * 14).toFixed(2)}px`);
    };

    const applyResize = () => {
      size.width = body.offsetWidth;
      size.height = body.offsetHeight;
      size.scale = Math.min(window.devicePixelRatio || 1, MAX_DPR);
      const w = Math.max(1, Math.round(size.width * size.scale));
      const h = Math.max(1, Math.round(size.height * size.scale));
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
    };

    const frame = (now: number) => {
      raf = 0;
      if (resizePending) {
        resizePending = false;
        applyResize();
      }
      if (lost) return;
      const dt = Math.min(0.05, (now - last) / 1000 || 0);
      last = now;
      const slow = now < slowUntil;
      const stiffness = slow ? 24 : 120;
      const damping = slow ? 9 : 16;
      const steps = Math.max(1, Math.ceil(dt / (1 / 120)));
      const h = dt / steps;
      for (let i = 0; i < steps; i++) {
        for (const axis of [x, y]) {
          axis.v += (stiffness * (axis.target - axis.p) - damping * axis.v) * h;
          axis.p += axis.v * h;
        }
      }
      const tau = light.target > light.p ? 0.18 : slow ? 0.9 : 0.45;
      light.p += (light.target - light.p) * (1 - Math.exp(-dt / tau));
      if (presence < 1) presence = clamp((now - presenceStart) / 650, 0, 1);

      const moving =
        Math.abs(x.target - x.p) > 0.0005 ||
        Math.abs(y.target - y.p) > 0.0005 ||
        Math.abs(x.v) > 0.0005 ||
        Math.abs(y.v) > 0.0005 ||
        Math.abs(light.target - light.p) > 0.002 ||
        presence < 1;
      if (!moving) {
        x.p = x.target;
        y.p = y.target;
        x.v = 0;
        y.v = 0;
        light.p = light.target;
      }
      write();

      const s = settingsRef.current;
      const angle = (s.enableTilt ? s.tiltStrength : 0) * (Math.PI / 180);
      renderer.renderPlate({
        width: size.width,
        height: size.height,
        rotateX: y.p * angle,
        rotateY: -x.p * angle,
        glare: s.glare * light.p,
        pointerX: pointer.x,
        pointerY: pointer.y,
        settings: s,
      });

      if (moving && visible && pageVisible) raf = requestAnimationFrame(frame);
    };

    const wake = () => {
      if (raf || lost || !visible || !pageVisible) return;
      last = performance.now();
      raf = requestAnimationFrame(frame);
    };
    wakeRef.current = wake;

    const aim = (nx: number, ny: number, on = true) => {
      x.target = clamp(nx, -1, 1);
      y.target = clamp(ny, -1, 1);
      light.target = on ? 1 : 0;
      slowUntil = 0;
      wake();
    };

    const aimAt = (event: PointerEvent) => {
      const rect = root.getBoundingClientRect();
      if (!rect.width || !rect.height) return;
      const nx = ((event.clientX - rect.left) / rect.width) * 2 - 1;
      const ny = ((event.clientY - rect.top) / rect.height) * 2 - 1;
      pointer.x = nx * size.width * 0.5;
      pointer.y = ny * size.height * 0.5;
      aim(nx, ny);
    };

    const release = () => aim(0, 0, false);
    const onEnter = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') aimAt(event);
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerType === 'mouse' || event.pointerId === touchId) aimAt(event);
    };
    const onLeave = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') release();
    };
    const onDown = (event: PointerEvent) => {
      if (event.pointerType === 'mouse') return;
      touchId = event.pointerId;
      aimAt(event);
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== touchId) return;
      touchId = null;
      release();
    };

    root.addEventListener('pointerenter', onEnter);
    root.addEventListener('pointermove', onMove);
    root.addEventListener('pointerleave', onLeave);
    root.addEventListener('pointerdown', onDown);
    root.addEventListener('pointerup', onUp);
    root.addEventListener('pointercancel', onUp);

    const onLost = (event: Event) => {
      event.preventDefault();
      lost = true;
      cancelAnimationFrame(raf);
      raf = 0;
    };
    const onRestored = () => setGeneration((value) => value + 1);
    canvas.addEventListener('webglcontextlost', onLost);
    canvas.addEventListener('webglcontextrestored', onRestored);

    const resizeObserver = new ResizeObserver(() => {
      resizePending = true;
      wake();
    });
    resizeObserver.observe(body);
    resizePending = true;

    const startIntro = () => {
      const now = performance.now();
      x.p = 0.62;
      y.p = -0.55;
      light.p = 1;
      pointer.x = 0.62 * size.width * 0.5;
      pointer.y = -0.55 * size.height * 0.5;
      presence = 0;
      presenceStart = now;
      slowUntil = now + INTRO_MS;
    };

    const intersection = new IntersectionObserver((entries) => {
      visible = entries.some((entry) => entry.isIntersecting);
      // The intro plays when the card first scrolls into view, not at mount.
      if (visible && introPending) {
        introPending = false;
        startIntro();
      }
      wake();
    });
    intersection.observe(root);

    // A nav jump past (or onto) this card: show it finished, no late intro.
    const onSettle = () => {
      introPending = false;
      if (presence < 1) {
        presence = 1;
        slowUntil = 0;
        light.target = 0;
      }
      write();
      wake();
    };
    root.addEventListener(SETTLE_EVENT, onSettle);

    const onVisibility = () => {
      pageVisible = document.visibilityState !== 'hidden';
      wake();
    };
    document.addEventListener('visibilitychange', onVisibility);

    if (!introPending) {
      root.style.removeProperty('--rc-presence');
      root.style.removeProperty('--rc-lift');
    }
    write();
    wake();

    return () => {
      cancelAnimationFrame(raf);
      wakeRef.current = null;
      resizeObserver.disconnect();
      intersection.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      root.removeEventListener('pointerenter', onEnter);
      root.removeEventListener('pointermove', onMove);
      root.removeEventListener('pointerleave', onLeave);
      root.removeEventListener('pointerdown', onDown);
      root.removeEventListener('pointerup', onUp);
      root.removeEventListener('pointercancel', onUp);
      root.removeEventListener(SETTLE_EVENT, onSettle);
      canvas.removeEventListener('webglcontextlost', onLost);
      canvas.removeEventListener('webglcontextrestored', onRestored);
      renderer.dispose();
    };
  }, [generation, mode]);

  const corner = Math.max(0, radius);
  const cardStyle = {
    ...THEMES[palette],
    '--rc-width': toPx(width),
    '--rc-height': toPx(height),
    '--rc-radius': `${corner}px`,
    '--rc-pad': `${Math.round(clamp(corner * 0.8, 16, 22))}px`,
  } as Record<string, string> as CSSProperties;

  return (
    <div
      ref={rootRef}
      className={['reflective-card', mode === 'static' ? 'reflective-card--static' : '', className].filter(Boolean).join(' ')}
      data-reflective={mode}
      style={{ ...cardStyle, ...style }}
    >
      <div ref={bodyRef} className="reflective-card__body">
        {mode === 'gl' ? <canvas ref={canvasRef} className="reflective-card__canvas" aria-hidden="true" /> : null}
        <div className="reflective-card__content">{children}</div>
        <span className="reflective-card__rim" aria-hidden="true" />
      </div>
    </div>
  );
};

export default memo(ReflectiveCard);
