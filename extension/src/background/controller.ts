import type { MeetCaptureCommand } from '../meet/contract';
import { meetingPlatform } from '../meeting-tabs';
import {
  OFFSCREEN_PATH,
  friendlyStartError,
  type CaptureOptions,
  type MicHint,
  type MicState,
  type ClickOutcome,
  type OffscreenCommand,
  type PanelEvent,
  type PanelPortMessage,
  type StartFailure,
  type StartResult,
} from '../messages';
import { loadSettings, type Settings } from '../settings';

/** How long the service worker waits for the user to log in on the opened tab. */
export const LOGIN_WAIT_MS = 2 * 60_000;
export const LOGIN_POLL_MS = 3000;

export interface WatchPort {
  onMessage: { addListener(cb: (message: unknown) => void): void };
  onDisconnect: { addListener(cb: () => void): void };
  disconnect(): void;
}

/** The chrome.* surface the controller needs (real APIs in index.ts, fakes in tests). */
export interface BackgroundDeps {
  tabCapture: { getMediaStreamId(options: { targetTabId: number }): Promise<string> };
  offscreen: { createDocument(params: { url: string; reasons: string[]; justification: string }): Promise<void> };
  runtime: {
    getURL(path: string): string;
    getContexts(filter: { contextTypes?: string[]; documentUrls?: string[] }): Promise<Array<{ contextType: string }>>;
    sendMessage(message: OffscreenCommand): Promise<unknown>;
  };
  sidePanel: {
    setOptions(options: { tabId: number; path?: string; enabled: boolean }): Promise<void>;
    open(options: { tabId: number }): Promise<void>;
  };
  tabs: {
    get(tabId: number): Promise<{ id?: number; url?: string }>;
    /** To the content script of a tab (the Meet speaker signal switches on and off with the capture). */
    sendMessage?(tabId: number, message: MeetCaptureCommand): Promise<unknown>;
    create(props: { url: string; active?: boolean }): Promise<unknown>;
  };
  tokens: { getToken(): Promise<string | null> };
  /** chrome.storage.local (remembered settings). */
  storage: { get(keys: string | string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
  /** Current recording-notice version from the server, or null when unreachable. */
  fetchNoticeVersion(): Promise<string | null>;
  /** Microphone permission of the extension origin; absent = treated as granted. */
  micState?(): Promise<MicState>;
  /** Port to the offscreen document's panel hub (same feed the side panel gets); lets the service worker see session.started. */
  connectPanelPort?(): WatchPort;
  backendUrl: string;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
}

/**
 * Service-worker logic (ARCHITECTURE §15.2): user gesture → tabCapture stream id → one offscreen document →
 * offscreen.start (the offscreen document then sends auth and session.start).
 */
export class BackgroundController {
  /** Tab whose audio is being captured, or null. */
  captureTabId: number | null = null;
  private creating: Promise<void> | null = null;

  constructor(private readonly deps: BackgroundDeps) {}

  /** Must run from a user gesture (side-panel Start button or action click). */
  async start(tabId: number, options: CaptureOptions): Promise<StartResult> {
    if (this.captureTabId !== null) return { ok: false, error: 'ALREADY_RUNNING', message: friendlyStartError('ALREADY_RUNNING') };
    // Recording notice first (§16): no tab capture before the user confirmed that participants were informed.
    if (!options.consent) {
      return { ok: false, error: 'CONSENT_MISSING', message: friendlyStartError('CONSENT_MISSING') };
    }
    const tab = await this.deps.tabs.get(tabId).catch(() => null);
    if (!tab || !meetingPlatform(tab.url)) {
      return { ok: false, error: 'NOT_MEETING_TAB', message: friendlyStartError('NOT_MEETING_TAB') };
    }
    // First, while the gesture is fresh: the stream id.
    let streamId: string;
    try {
      streamId = await this.deps.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (err) {
      return { ok: false, error: 'TAB_CAPTURE_FAILED', message: friendlyStartError('TAB_CAPTURE_FAILED', err instanceof Error ? err.message : '') };
    }
    const token = await this.deps.tokens.getToken();
    if (!token) {
      return { ok: false, error: 'NO_TOKEN', message: friendlyStartError('NO_TOKEN') };
    }
    await this.ensureOffscreen();
    this.captureTabId = tabId;
    await this.deps.runtime.sendMessage({ target: 'offscreen', type: 'offscreen.start', streamId, token, options });
    void this.tellContentScript(tabId, true);
    this.watchSession();
    return { ok: true };
  }

  /** What the last click/shortcut did (the panel opens after it and asks). */
  lastOutcome: ClickOutcome | null = null;
  /** True while the login tab is open and the token is being polled. */
  loginPending = false;
  /** Meeting tab whose start waits for one user action (login, consent, mic, server). Its activeTab grant stays valid until a reload. */
  pendingTabId: number | null = null;
  private readonly openedSessions = new Set<string>();
  /** Tabs whose panel was switched off as the last way to close it; re-enabled by the next action click. */
  private readonly panelDisabledTabs = new Set<number>();

  /** Last-resort "close the panel": disable it for the tab (the next toolbar click / Alt+M enables it again). */
  async disablePanel(tabId: number): Promise<void> {
    this.panelDisabledTabs.add(tabId);
    await this.deps.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: false });
  }

  /**
   * Toolbar click or Alt+M (a user gesture on this tab, which also grants activeTab): open the panel FIRST,
   * then start with the remembered settings when this is a meeting tab. Never throws. When something is missing
   * (login, consent, microphone, server) the tab stays pending and `continueStart` finishes it after the one action.
   */
  async onActionClick(tab: { id?: number; url?: string }): Promise<ClickOutcome> {
    const tabId = tab.id;
    if (tabId === undefined) return this.remember({ kind: 'panel_only' });
    // A panel the user closed with "Paneli kapat" (fallback: disabled for the tab) is enabled again by this click.
    if (this.panelDisabledTabs.delete(tabId)) void this.deps.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: true }).catch(() => undefined);
    const opened = this.deps.sidePanel.open({ tabId }).catch(() => undefined); // gesture-sensitive: before any await
    if (this.captureTabId !== null || !meetingPlatform(tab.url)) {
      await opened;
      return this.remember({ kind: 'panel_only' });
    }
    this.pendingTabId = tabId;
    const outcome = await this.attempt(tabId, { gesture: true });
    await opened;
    return outcome;
  }

  /**
   * The user did the one missing action (logged in, confirmed the notice, answered the mic prompt, restarted the
   * server): run the same checks again for the same tab, no new icon click needed.
   */
  async continueStart(tabId?: number, mic?: MicHint): Promise<ClickOutcome> {
    const id = tabId ?? this.pendingTabId;
    if (id === null || id === undefined) return this.remember({ kind: 'panel_only' });
    if (this.captureTabId !== null) return this.lastOutcome ?? { kind: 'started' };
    const tab = await this.deps.tabs.get(id).catch(() => null);
    if (!tab || !meetingPlatform(tab.url)) {
      this.pendingTabId = null;
      return this.remember({ kind: 'panel_only' });
    }
    this.pendingTabId = id;
    return this.attempt(id, { gesture: false, ...(mic ? { mic } : {}) });
  }

  /** The shared first-run state machine: login -> server -> consent -> microphone -> start. */
  private async attempt(tabId: number, o: { gesture: boolean; mic?: MicHint }): Promise<ClickOutcome> {
    // Login first: tabs.create also needs the gesture, so no await may precede it except the token check.
    const token = await this.deps.tokens.getToken();
    const noticeVersion = await this.deps.fetchNoticeVersion();
    if (noticeVersion === null) return this.remember({ kind: 'server_down', tabId });
    if (!token) {
      if (o.gesture) void this.deps.tabs.create({ url: `${this.deps.backendUrl}/login?next=/app` }).catch(() => undefined);
      this.waitForLogin();
      return this.remember({ kind: 'login_needed', tabId });
    }
    const settings = await loadSettings(this.deps.storage);
    if (settings.consentVersion !== noticeVersion) return this.remember({ kind: 'consent_needed', tabId });

    let useMic = settings.mic;
    let micOff: 'denied' | 'chosen' | undefined;
    if (useMic && o.mic === 'off') {
      useMic = false;
      micOff = 'chosen';
    } else if (useMic) {
      const state: MicState = o.mic === 'granted' ? 'granted' : o.mic === 'denied' ? 'denied' : ((await this.deps.micState?.()) ?? 'granted');
      if (state === 'prompt') return this.remember({ kind: 'mic_needed', tabId });
      if (state === 'denied') {
        useMic = false;
        micOff = 'denied';
      }
    }
    const now = this.deps.now ?? Date.now;
    const res = await this.start(tabId, optionsFrom({ ...settings, mic: useMic }, noticeVersion, new Date(now()).toISOString()));
    if (res.ok) {
      this.pendingTabId = null;
      return this.remember({ kind: 'started', ...(micOff ? { micOff } : {}) });
    }
    if (res.error === 'NO_TOKEN') return this.remember({ kind: 'login_needed', tabId });
    this.pendingTabId = null;
    return this.remember({ kind: 'error', error: res.error, message: res.message });
  }

  private remember(o: ClickOutcome): ClickOutcome {
    this.lastOutcome = o;
    return o;
  }

  /** Poll for the token after the login tab was opened; continues the pending start on success, stops after LOGIN_WAIT_MS. */
  private waitForLogin(): void {
    if (this.loginPending) return;
    this.loginPending = true;
    const now = this.deps.now ?? Date.now;
    const later = this.deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
    const deadline = now() + LOGIN_WAIT_MS;
    const tick = async (): Promise<void> => {
      const token = await this.deps.tokens.getToken().catch(() => null);
      if (token || now() >= deadline) {
        this.loginPending = false;
        if (token && this.pendingTabId !== null) void this.continueStart().catch(() => undefined);
        return;
      }
      later(() => void tick(), LOGIN_POLL_MS);
    };
    later(() => void tick(), LOGIN_POLL_MS);
  }

  /**
   * Once per session: open the meeting's web page in a background tab next to the meeting (setting openAppPage).
   * Fed with the session.started events the offscreen document publishes.
   */
  async onSessionStarted(sessionId: string): Promise<void> {
    if (this.openedSessions.has(sessionId)) return;
    this.openedSessions.add(sessionId);
    const settings = await loadSettings(this.deps.storage);
    if (!settings.openAppPage) return;
    await this.deps.tabs.create({ url: `${this.deps.backendUrl}/app/meeting/${encodeURIComponent(sessionId)}`, active: false }).catch(() => undefined);
  }

  /** Panel Stop, tab closed or meeting left: the offscreen document sends session.end. */
  async stop(): Promise<void> {
    if (this.captureTabId === null) {
      // The service worker may have been asleep (state lost) while the offscreen document still captures: still stop it.
      const url = this.deps.runtime.getURL(OFFSCREEN_PATH);
      const existing = await this.deps.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] }).catch(() => []);
      if (existing.length > 0) await this.deps.runtime.sendMessage({ target: 'offscreen', type: 'offscreen.stop' }).catch(() => undefined);
      return;
    }
    const tabId = this.captureTabId;
    this.captureTabId = null;
    void this.tellContentScript(tabId, false);
    await this.deps.runtime.sendMessage({ target: 'offscreen', type: 'offscreen.stop' }).catch(() => undefined);
  }

  /** Side panel only on meeting tabs (sidePanel.setOptions per tab). */
  async onTabUrl(tabId: number, url: string | undefined): Promise<void> {
    const meeting = meetingPlatform(url) !== null;
    if (!meeting && tabId === this.pendingTabId) this.pendingTabId = null;
    await this.deps.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: meeting });
    // Navigating away from the meeting (leaving the call) ends the capture.
    if (!meeting && tabId === this.captureTabId) await this.stop();
  }

  async onTabRemoved(tabId: number): Promise<void> {
    if (tabId === this.pendingTabId) this.pendingTabId = null;
    if (tabId === this.captureTabId) await this.stop();
  }

  private watchPort: WatchPort | null = null;

  /** Follow the offscreen feed while capturing, to react to session.started (web page tab). Reconnects while capturing. */
  private watchSession(): void {
    if (!this.deps.connectPanelPort || this.watchPort) return;
    let port: WatchPort;
    try {
      port = this.deps.connectPanelPort();
    } catch {
      return;
    }
    this.watchPort = port;
    const handle = (events: PanelEvent[]): void => {
      for (const e of events) if (e.kind === 'server' && e.msg.type === 'session.started') void this.onSessionStarted(e.msg.sessionId);
    };
    port.onMessage.addListener((raw) => {
      const m = raw as PanelPortMessage;
      handle(m.type === 'replay' ? m.events : [m.event]);
    });
    port.onDisconnect.addListener(() => {
      if (this.watchPort === port) this.watchPort = null;
      const later = this.deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
      if (this.captureTabId !== null) later(() => this.watchSession(), 1000);
    });
  }

  /** The offscreen document reports the end of a session (ended or failed). */
  onCaptureFinished(): void {
    this.watchPort?.disconnect();
    this.watchPort = null;
    if (this.captureTabId !== null) void this.tellContentScript(this.captureTabId, false);
    this.captureTabId = null;
  }

  /** The content script forwards speaker signals only while a capture of its tab runs. No receiver = fine. */
  private async tellContentScript(tabId: number, active: boolean): Promise<void> {
    try {
      await this.deps.tabs.sendMessage?.(tabId, { type: 'speakers.capture', active });
    } catch {
      /* no content script in this tab (not Meet, or not loaded yet) */
    }
  }

  /** Create the offscreen document once (runtime.getContexts check; concurrent calls share one creation). */
  private async ensureOffscreen(): Promise<void> {
    const url = this.deps.runtime.getURL(OFFSCREEN_PATH);
    const existing = await this.deps.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT'], documentUrls: [url] });
    if (existing.length > 0) return;
    this.creating ??= this.deps.offscreen
      .createDocument({
        url: OFFSCREEN_PATH,
        reasons: ['USER_MEDIA'],
        justification: 'Capture the meeting tab audio and stream it to Minuvo for live captions.',
      })
      .finally(() => {
        this.creating = null;
      });
    await this.creating;
  }
}

export function optionsFrom(settings: Settings, noticeVersion: string, confirmedAt: string): CaptureOptions {
  return {
    mic: settings.mic,
    sourceLanguage: settings.sourceLanguage,
    targetLanguage: settings.targetLanguage,
    consent: { noticeVersion, method: 'user_confirmed', confirmedAt },
  };
}

export type { StartFailure };
