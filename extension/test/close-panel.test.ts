import { describe, expect, it } from 'vitest';
import { closeSidePanel } from '../src/panel/close-panel';
import { PanelHub } from '../src/offscreen/hub';

function deps(over: Partial<Parameters<typeof closeSidePanel>[1]> = {}) {
  const calls: string[] = [];
  return {
    calls,
    d: {
      windowClose: () => void calls.push('window.close'),
      stillOpen: async () => true,
      disableForTab: async (id: number) => void calls.push(`disable:${id}`),
      ...over,
    },
  };
}

describe('closeSidePanel', () => {
  it('uses chrome.sidePanel.close when available', async () => {
    const x = deps({ sidePanelClose: async ({ tabId }) => void x.calls.push(`close:${tabId}`) });
    expect(await closeSidePanel(7, x.d)).toBe('api');
    expect(x.calls).toEqual(['close:7']);
  });
  it('falls back to window.close when the API is missing or throws', async () => {
    const a = deps({ stillOpen: async () => false });
    expect(await closeSidePanel(7, a.d)).toBe('window');
    const b = deps({ sidePanelClose: async () => { throw new Error('x'); }, stillOpen: async () => false });
    expect(await closeSidePanel(7, b.d)).toBe('window');
  });
  it('disables the panel for the tab when nothing else closed it', async () => {
    const x = deps();
    expect(await closeSidePanel(7, x.d)).toBe('disabled');
    expect(x.calls).toEqual(['window.close', 'disable:7']);
  });
});

describe('PanelHub.reset', () => {
  it('tells open panels to drop the previous meeting', () => {
    const hub = new PanelHub();
    const posted: unknown[] = [];
    hub.attach({ postMessage: (m: unknown) => void posted.push(m), onDisconnect: { addListener: () => undefined } } as never);
    posted.length = 0;
    hub.reset();
    expect(posted).toEqual([{ type: 'replay', events: [] }]);
  });
});
