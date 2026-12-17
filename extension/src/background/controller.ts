import type { MeetCaptureCommand } from '../meet/contract';
import { meetingPlatform } from '../meeting-tabs';
import {
  OFFSCREEN_PATH,
  friendlyStartError,
  type CaptureOptions,
  type ClickOutcome,
  type OffscreenCommand,
  type StartFailure,
  type StartResult,
} from '../messages';
import { loadSettings, type Settings } from '../settings';

/** How long the service worker waits for the user to log in on the opened tab. */
export const LOGIN_WAIT_MS = 2 * 60_000;
export const LOGIN_POLL_MS = 3000;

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
    create(props: { url: string }): Promise<unknown>;
  };
  tokens: { getToken(): Promise<string | null> };
  /** chrome.storage.local (remembered settings). */
  storage: { get(keys: string | string[]): Promise<Record<string, unknown>>; set(items: Record<string, unknown>): Promise<void> };
  /** Current recording-notice version from the server, or null when unreachable. */
  fetchNoticeVersion(): Promise<string | null>;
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
    return { ok: true };
  }

  /** What the last click/shortcut did (the panel opens after it and asks). */
  lastOutcome: ClickOutcome | null = null;
  /** True while the login tab is open and the token is being polled. */
  loginPending = false;

  /**
   * Toolbar click or Alt+M (a user gesture on this tab, which also grants activeTab): open the panel FIRST,
   * then start with the remembered settings when this is a meeting tab. Never throws.
   */
  async onActionClick(tab: { id?: number; url?: string }): Promise<ClickOutcome> {
    const tabId = tab.id;
    if (tabId === undefined) return this.remember({ kind: 'panel_only' });
    const opened = this.deps.sidePanel.open({ tabId }).catch(() => undefined); // gesture-sensitive: before any await
    if (this.captureTabId !== null || !meetingPlatform(tab.url)) {
      await opened;
      return this.remember({ kind: 'panel_only' });
    }
    // Login first: tabs.create also needs the gesture, so no await may precede it except the token check.
    const token = await this.deps.tokens.getToken();
    if (!token) {
      await opened;
      void this.deps.tabs.create({ url: `${this.deps.backendUrl}/login?next=/app` }).catch(() => undefined);
      this.waitForLogin();
      return this.remember({ kind: 'login_needed' });
    }
    const settings = await loadSettings(this.deps.storage);
    const noticeVersion = (await this.deps.fetchNoticeVersion()) ?? settings.consentVersion;
    await opened;
    if (!noticeVersion || settings.consentVersion !== noticeVersion) return this.remember({ kind: 'consent_needed' });
    const now = this.deps.now ?? Date.now;
    const res = await this.start(tabId, optionsFrom(settings, noticeVersion, new Date(now()).toISOString()));
    if (res.ok) return this.remember({ kind: 'started' });
    return this.remember({ kind: 'error', error: res.error, message: res.message });
  }

  private remember(o: ClickOutcome): ClickOutcome {
    this.lastOutcome = o;
    return o;
  }

  /** Poll for the token after the login tab was opened; stops on success or after LOGIN_WAIT_MS. */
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
        return;
      }
      later(() => void tick(), LOGIN_POLL_MS);
    };
    later(() => void tick(), LOGIN_POLL_MS);
  }

  /** Panel Stop, tab closed or meeting left: the offscreen document sends session.end. */
  async stop(): Promise<void> {
    if (this.captureTabId === null) return;
    const tabId = this.captureTabId;
    this.captureTabId = null;
    void this.tellContentScript(tabId, false);
    await this.deps.runtime.sendMessage({ target: 'offscreen', type: 'offscreen.stop' }).catch(() => undefined);
  }

  /** Side panel only on meeting tabs (sidePanel.setOptions per tab). */
  async onTabUrl(tabId: number, url: string | undefined): Promise<void> {
    const meeting = meetingPlatform(url) !== null;
    await this.deps.sidePanel.setOptions({ tabId, path: 'sidepanel.html', enabled: meeting });
    // Navigating away from the meeting (leaving the call) ends the capture.
    if (!meeting && tabId === this.captureTabId) await this.stop();
  }

  async onTabRemoved(tabId: number): Promise<void> {
    if (tabId === this.captureTabId) await this.stop();
  }

  /** The offscreen document reports the end of a session (ended or failed). */
  onCaptureFinished(): void {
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
