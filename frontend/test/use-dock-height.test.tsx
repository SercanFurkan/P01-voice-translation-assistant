import { render } from '@testing-library/react';
import { useRef } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOCK_HEIGHT_VAR, useDockHeight } from '../src/ui/use-dock-height';

let dockHeight = 64;
const callbacks: Array<() => void> = [];
const disconnect = vi.fn();

class FakeResizeObserver {
  constructor(callback: () => void) { callbacks.push(callback); }
  observe() {}
  unobserve() {}
  disconnect = disconnect;
}

function Harness({ active }: { active: boolean }) {
  const host = useRef<HTMLDivElement>(null);
  const dock = useRef<HTMLDivElement>(null);
  useDockHeight(host, dock, active);
  return (
    <div ref={host} data-testid="host">
      <div
        ref={(el) => {
          dock.current = el;
          if (el) el.getBoundingClientRect = () => ({ height: dockHeight }) as DOMRect;
        }}
      />
    </div>
  );
}

describe('useDockHeight (UB-07)', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    callbacks.length = 0;
    disconnect.mockClear();
    dockHeight = 64;
  });

  it('publishes the dock height and follows it when the dock wraps to two rows', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { getByTestId, rerender } = render(<Harness active />);
    const host = getByTestId('host');
    expect(host.style.getPropertyValue(DOCK_HEIGHT_VAR)).toBe('64px');

    dockHeight = 111.5; // wrapped beside the docked notes panel
    callbacks.forEach((cb) => cb());
    expect(host.style.getPropertyValue(DOCK_HEIGHT_VAR)).toBe('112px');

    // Leaving the live screen removes the override so the CSS falls back to --dock-h.
    rerender(<Harness active={false} />);
    expect(disconnect).toHaveBeenCalled();
    expect(host.style.getPropertyValue(DOCK_HEIGHT_VAR)).toBe('');
  });

  it('does nothing while inactive', () => {
    vi.stubGlobal('ResizeObserver', FakeResizeObserver);
    const { getByTestId } = render(<Harness active={false} />);
    expect(getByTestId('host').style.getPropertyValue(DOCK_HEIGHT_VAR)).toBe('');
    expect(callbacks).toHaveLength(0);
  });
});
