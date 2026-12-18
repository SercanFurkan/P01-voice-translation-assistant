export interface ClosePanelDeps {
  /** chrome.sidePanel.close when this Chrome has it. */
  sidePanelClose?: (options: { tabId: number }) => Promise<void>;
  /** window.close() of the panel page. */
  windowClose: () => void;
  /** True while the panel page is still alive after the previous attempt. */
  stillOpen: () => Promise<boolean>;
  /** Last resort: ask the service worker to disable the panel for this tab. */
  disableForTab: (tabId: number) => Promise<void>;
}

/** Closes the side panel: sidePanel.close, then window.close, then disabling it for the tab (re-enabled by the next click). */
export async function closeSidePanel(tabId: number, deps: ClosePanelDeps): Promise<'api' | 'window' | 'disabled'> {
  if (deps.sidePanelClose) {
    try {
      await deps.sidePanelClose({ tabId });
      return 'api';
    } catch {
      /* fall through */
    }
  }
  deps.windowClose();
  if (!(await deps.stillOpen())) return 'window';
  await deps.disableForTab(tabId);
  return 'disabled';
}
