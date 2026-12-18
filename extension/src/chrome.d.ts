/**
 * Minimal typings for the chrome.* APIs this extension uses (no @types/chrome dependency, DECISIONS §4).
 * Only the members called in src/ are declared. Tests pass fakes with the same shapes.
 */
declare namespace chrome {
  namespace runtime {
    interface Port {
      name: string;
      postMessage(message: unknown): void;
      disconnect(): void;
      onMessage: Event<(message: unknown, port: Port) => void>;
      onDisconnect: Event<(port: Port) => void>;
    }
    interface MessageSender {
      tab?: tabs.Tab;
      url?: string;
    }
    interface ExtensionContext {
      contextType: string;
      documentUrl?: string;
    }
    const id: string;
    const lastError: { message?: string } | undefined;
    function getURL(path: string): string;
    function sendMessage(message: unknown): Promise<unknown>;
    function connect(info?: { name?: string }): Port;
    function getContexts(filter: { contextTypes?: string[]; documentUrls?: string[] }): Promise<ExtensionContext[]>;
    const onMessage: Event<(message: unknown, sender: MessageSender, sendResponse: (response?: unknown) => void) => boolean | void>;
    const onConnect: Event<(port: Port) => void>;
  }

  namespace tabs {
    interface Tab {
      id?: number;
      url?: string;
      active?: boolean;
    }
    interface TabChangeInfo {
      url?: string;
      status?: string;
    }
    function get(tabId: number): Promise<Tab>;
    function sendMessage(tabId: number, message: unknown): Promise<unknown>;
    function query(q: { active?: boolean; currentWindow?: boolean }): Promise<Tab[]>;
    function create(props: { url: string; active?: boolean }): Promise<Tab>;
    const onUpdated: Event<(tabId: number, info: TabChangeInfo, tab: Tab) => void>;
    const onRemoved: Event<(tabId: number) => void>;
    const onActivated: Event<(info: { tabId: number }) => void>;
  }

  namespace windows {
    function create(props: { url: string; type?: 'popup' | 'normal'; width?: number; height?: number; focused?: boolean }): Promise<unknown>;
  }

  namespace tabCapture {
    function getMediaStreamId(options: { targetTabId?: number; consumerTabId?: number }): Promise<string>;
  }

  namespace offscreen {
    function createDocument(params: { url: string; reasons: string[]; justification: string }): Promise<void>;
    function closeDocument(): Promise<void>;
  }

  namespace sidePanel {
    function setOptions(options: { tabId?: number; path?: string; enabled?: boolean }): Promise<void>;
    function open(options: { tabId?: number; windowId?: number }): Promise<void>;
    /** Chrome 141+; feature-detect before use. */
    const close: ((options: { tabId?: number; windowId?: number }) => Promise<void>) | undefined;
    function setPanelBehavior(behavior: { openPanelOnActionClick?: boolean }): Promise<void>;
  }

  namespace action {
    const onClicked: Event<(tab: tabs.Tab) => void>;
  }

  namespace storage {
    interface StorageArea {
      get(keys: string | string[]): Promise<Record<string, unknown>>;
      set(items: Record<string, unknown>): Promise<void>;
      remove(keys: string | string[]): Promise<void>;
    }
    const session: StorageArea;
    const local: StorageArea;
  }

  interface Event<T extends (...args: never[]) => unknown> {
    addListener(callback: T): void;
    removeListener(callback: T): void;
  }
}
