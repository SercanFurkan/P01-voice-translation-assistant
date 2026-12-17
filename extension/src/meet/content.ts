/**
 * Content script for Google Meet, Teams web and Zoom web (classic script, bundled to one file by vite.content.config.ts).
 * Read-only: it never writes to the page, never clicks, never sends anything to a web server. It tells the extension
 * who is in the call and who speaks (see ./agent.ts); the offscreen document decides whether the backend gets it.
 */
import { MeetPageAgent, debugRequested } from './agent';
import type { MeetSignalEnvelope } from './contract';
import { ALL_ADAPTERS } from './platforms';

function readLocalStorageFlag(): string | null {
  try {
    return localStorage.getItem('minuvoDebug');
  } catch {
    return null;
  }
}

async function boot(): Promise<void> {
  let stored: unknown = null;
  try {
    stored = (await chrome.storage.local.get('minuvoDebug'))['minuvoDebug'];
  } catch {
    /* storage unavailable: URL and localStorage flags still work */
  }
  const debug = debugRequested(location.search, readLocalStorageFlag(), stored);

  const agent: MeetPageAgent = new MeetPageAgent({
    adapters: ALL_ADAPTERS,
    doc: document,
    getStyle: (el, pseudo) => getComputedStyle(el, pseudo),
    href: () => location.href,
    now: () => Date.now(),
    setInterval: (fn, ms) => setInterval(fn, ms),
    clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
    send: (envelope: MeetSignalEnvelope) => {
      // After an extension reload this script is orphaned: stop quietly.
      if (!chrome.runtime?.id) {
        agent.stop();
        return;
      }
      void chrome.runtime.sendMessage(envelope).catch(() => undefined); // nobody listening = no capture: fine
    },
    ...(debug ? { log: (line: string) => console.debug(`[minuvo:meet] ${line}`) } : {}),
  });

  chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
    if (!chrome.runtime?.id) return false;
    const response = agent.handleMessage(raw);
    if (response !== undefined) sendResponse(response);
    return false;
  });

  agent.start();
  if (debug) console.debug('[minuvo:meet] content script ready (debug on; names are never logged)');
}

void boot();
