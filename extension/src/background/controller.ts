import type { MeetCaptureCommand } from '../meet/contract';
import { meetingPlatform } from '../meeting-tabs';
import { OFFSCREEN_PATH, type CaptureOptions, type OffscreenCommand, type StartResult } from '../messages';

/** The chrome.* surface the controller needs (real APIs in index.ts, fakes in tests). */
export interface BackgroundDeps {
  tabCapture: { getMediaStreamId(options: { targetTabId: number }): Promise<string> };
  offscreen: { createDocument(params: { url: string; reasons: string[]; justification: string }): Promise<void> };
  runtime: {
    getURL(path: string): string;
    getContexts(filter: { contextTypes?: string[]; documentUrls?: string[] }): Promise<Array<{ contextType: string }>>;
    sendMessage(message: OffscreenCommand): Promise<unknown>;
  };
  sidePanel: { setOptions(options: { tabId: number; path?: string; enabled: boolean }): Promise<void> };
  tabs: {
    get(tabId: number): Promise<{ id?: number; url?: string }>;
    /** To the content script of a tab (the Meet speaker signal switches on and off with the capture). */
    sendMessage?(tabId: number, message: MeetCaptureCommand): Promise<unknown>;
  };
  tokens: { getToken(): Promise<string | null> };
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
    if (this.captureTabId !== null) return { ok: false, error: 'ALREADY_RUNNING', message: 'Minuvo is already capturing a meeting tab.' };
    // Recording notice first (§16): no tab capture before the user confirmed that participants were informed.
    if (!options.consent) {
      return { ok: false, error: 'CONSENT_MISSING', message: 'Confirm that you informed the participants before starting.' };
    }
    const tab = await this.deps.tabs.get(tabId).catch(() => null);
    if (!tab || !meetingPlatform(tab.url)) {
      return { ok: false, error: 'NOT_MEETING_TAB', message: 'Open a Google Meet, Teams or Zoom web meeting in this tab first.' };
    }
    // First, while the gesture is fresh: the stream id.
    let streamId: string;
    try {
      streamId = await this.deps.tabCapture.getMediaStreamId({ targetTabId: tabId });
    } catch (err) {
      return { ok: false, error: 'TAB_CAPTURE_FAILED', message: `Tab audio could not be captured: ${err instanceof Error ? err.message : 'unknown error'}` };
    }
    const token = await this.deps.tokens.getToken();
    if (!token) {
      return { ok: false, error: 'NO_TOKEN', message: 'Log in to Minuvo in this browser, or pair the extension with a code.' };
    }
    await this.ensureOffscreen();
    this.captureTabId = tabId;
    await this.deps.runtime.sendMessage({ target: 'offscreen', type: 'offscreen.start', streamId, token, options });
    if (meetingPlatform(tab.url) === 'meet') void this.tellContentScript(tabId, true);
    return { ok: true };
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

  /** The Meet content script forwards speaker signals only while a capture of its tab runs. No receiver = fine. */
  private async tellContentScript(tabId: number, active: boolean): Promise<void> {
    try {
      await this.deps.tabs.sendMessage?.(tabId, { type: 'meet.capture', active });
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
