import { BACKEND_URL } from '../config';
import type { AuthStatus, PanelRequest } from '../messages';
import { BackgroundController } from './controller';
import { TokenProvider } from './token';

const tokens = new TokenProvider({ backendUrl: BACKEND_URL, storage: chrome.storage.session, fetch: (...a) => fetch(...a) });

const controller = new BackgroundController({
  tabCapture: chrome.tabCapture,
  offscreen: chrome.offscreen,
  runtime: {
    getURL: (p) => chrome.runtime.getURL(p),
    getContexts: (f) => chrome.runtime.getContexts(f),
    sendMessage: (m) => chrome.runtime.sendMessage(m),
  },
  sidePanel: chrome.sidePanel,
  tabs: chrome.tabs,
  tokens,
  storage: chrome.storage.local,
  backendUrl: BACKEND_URL,
  fetchNoticeVersion: async () => {
    try {
      const r = await fetch(`${BACKEND_URL}/api/consent/notice?lang=tr`);
      return r.ok ? ((await r.json()) as { version: string }).version : null;
    } catch {
      return null;
    }
  },
});

// One click (or Alt+M, which fires the same event) opens the panel and starts; see controller.onActionClick.
void chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: false });
chrome.action.onClicked.addListener((tab) => void controller.onActionClick(tab));

chrome.tabs.onUpdated.addListener((tabId, info, tab) => {
  if (info.url !== undefined || info.status === 'complete') void controller.onTabUrl(tabId, tab.url);
});
chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs.get(tabId).then((t) => controller.onTabUrl(tabId, t.url));
});
chrome.tabs.onRemoved.addListener((tabId) => void controller.onTabRemoved(tabId));

chrome.runtime.onMessage.addListener((raw, _sender, sendResponse) => {
  const msg = raw as PanelRequest | { type: 'capture.finished' } | { target?: string };
  if ('target' in msg && msg.target === 'offscreen') return false; // not for us
  switch ((msg as { type?: string }).type) {
    case 'capture.start': {
      const m = msg as Extract<PanelRequest, { type: 'capture.start' }>;
      void controller.start(m.tabId, m.options).then(sendResponse);
      return true;
    }
    case 'capture.stop':
      void controller.stop().then(() => sendResponse({ ok: true }));
      return true;
    case 'capture.finished':
      controller.onCaptureFinished();
      return false;
    case 'pair.start':
      void tokens.startPairing().then(
        (pairing) => sendResponse({ ok: true, pairing }),
        () => sendResponse({ ok: false }),
      );
      return true;
    case 'auth.status':
      void tokens.hasToken().then((hasToken) => {
        const status: AuthStatus = { hasToken, pairing: tokens.currentPairing(), loginPending: controller.loginPending };
        sendResponse(status);
      });
      return true;
    case 'start.outcome':
      sendResponse(controller.lastOutcome);
      return false;
    case 'auth.logout':
      void tokens.logout().then(() => sendResponse({ ok: true }));
      return true;
    default:
      return false;
  }
});
