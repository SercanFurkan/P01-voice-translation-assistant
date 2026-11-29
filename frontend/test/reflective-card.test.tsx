import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import ReflectiveCard from '../src/components/reflective-card/ReflectiveCard';
import { WARM_SILVER } from '../src/components/reflective-card/presets';

function stubMatchMedia(reduce: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('prefers-reduced-motion') ? reduce : false,
    media: query,
    onchange: null,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  }));
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('ReflectiveCard', () => {
  it('renders children as real DOM text and falls back to the static card without WebGL', () => {
    stubMatchMedia(false);
    const { container } = render(
      <ReflectiveCard {...WARM_SILVER}>
        <h3>Notion</h3>
      </ReflectiveCard>,
    );
    expect(screen.getByRole('heading', { name: 'Notion' })).toBeTruthy();
    const root = container.querySelector<HTMLElement>('.reflective-card')!;
    expect(root.dataset.reflective).toBe('static');
    expect(root.classList.contains('reflective-card--static')).toBe(true);
    expect(container.querySelector('canvas')).toBeNull();
  });

  it('falls back when getContext("webgl2") returns null', () => {
    stubMatchMedia(false);
    vi.stubGlobal('WebGL2RenderingContext', class {});
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);
    const { container } = render(<ReflectiveCard {...WARM_SILVER}>Hello</ReflectiveCard>);
    expect(getContext).toHaveBeenCalled();
    const root = container.querySelector<HTMLElement>('.reflective-card')!;
    expect(root.dataset.reflective).toBe('static');
    expect(root.style.getPropertyValue('--rc-presence')).toBe('');
    expect(container.textContent).toContain('Hello');
  });

  it('with reduced motion never creates a canvas, tilt listeners or animation frames', () => {
    stubMatchMedia(true);
    vi.stubGlobal('WebGL2RenderingContext', class {});
    const raf = vi.spyOn(window, 'requestAnimationFrame');
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext');
    const add = vi.spyOn(HTMLElement.prototype, 'addEventListener');
    const { container } = render(<ReflectiveCard {...WARM_SILVER}>Calm</ReflectiveCard>);
    const root = container.querySelector<HTMLElement>('.reflective-card')!;
    fireEvent.pointerMove(root, { clientX: 10, clientY: 10, pointerType: 'mouse' });
    expect(root.dataset.reflective).toBe('static');
    expect(getContext).not.toHaveBeenCalled();
    expect(raf).not.toHaveBeenCalled();
    const onCard = add.mock.calls.filter(
      ([type], i) => String(type).startsWith('pointer') && add.mock.contexts[i] === root,
    );
    expect(onCard).toHaveLength(0);
    expect(root.style.getPropertyValue('--rc-rotate-x')).toBe('');
  });

  it('keeps vertical scrolling available on touch', () => {
    const css = readFileSync(resolve(__dirname, '../src/components/reflective-card/ReflectiveCard.css'), 'utf8');
    expect(css).toContain('touch-action: pan-y');
  });
});
