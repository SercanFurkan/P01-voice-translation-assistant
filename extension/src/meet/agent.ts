import type { PlatformAdapter } from './adapter';
import type { MeetSignalEnvelope, MeetStatus } from './contract';
import { POLL_MS } from './timing';
import { MeetTracker } from './tracker';

export interface AgentDeps {
  /** The platform readers this script knows; the first whose `isCallUrl` matches the page is used. */
  adapters: readonly PlatformAdapter[];
  doc: Document;
  getStyle?: (el: Element, pseudo?: string) => { opacity?: string };
  /** Current page URL (Meet is a single-page app: it changes without a reload). */
  href: () => string;
  now: () => number;
  setInterval: (fn: () => void, ms: number) => unknown;
  clearInterval: (handle: unknown) => void;
  /** Deliver a signal to the offscreen document. Failures (nobody listening) are the caller's to swallow. */
  send: (envelope: MeetSignalEnvelope) => void;
  /** Debug sink (pid-only lines); undefined = debugging off. */
  log?: (line: string) => void;
  createObserver?: (cb: MutationCallback) => MutationObserver;
}

const IDLE_STATUS: MeetStatus = { platform: null, inCall: false, participants: 0, speaking: [], strategies: [], signalAgeMs: null };

/**
 * The content script's brain, with every browser dependency injected. It runs the tracker while the tab is on a call
 * URL of a known platform and forwards signals only while the service worker says a capture of this tab is running, so an idle extension
 * costs the page almost nothing and sends nothing.
 */
export class MeetPageAgent {
  private tracker: MeetTracker | null = null;
  private timer: unknown = null;
  private capturing = false;

  constructor(private readonly deps: AgentDeps) {}

  start(): void {
    if (this.timer !== null) return;
    this.timer = this.deps.setInterval(() => this.poll(), POLL_MS);
  }

  stop(): void {
    if (this.timer !== null) this.deps.clearInterval(this.timer);
    this.timer = null;
    this.dropTracker();
  }

  /** One poll: follow the URL, then read the page. */
  poll(): void {
    const adapter = this.deps.adapters.find((a) => a.isCallUrl(this.deps.href())) ?? null;
    if (this.tracker && this.tracker.platform !== adapter?.id) this.dropTracker();
    if (adapter && !this.tracker) this.createTracker(adapter);
    this.tracker?.tick();
  }

  /** Capture of this tab started/ended (from the service worker). */
  setCapture(active: boolean): void {
    if (active === this.capturing) return;
    this.capturing = active;
    this.deps.log?.(`capture ${active ? 'on' : 'off'}`);
    if (active) this.tracker?.resync();
  }

  status(): MeetStatus {
    return this.tracker ? this.tracker.status() : IDLE_STATUS;
  }

  /** Handles messages from the extension; returns a response when one is due. */
  handleMessage(raw: unknown): MeetStatus | undefined {
    if (typeof raw !== 'object' || raw === null) return undefined;
    const m = raw as { type?: unknown; active?: unknown };
    if (m.type === 'speakers.capture') {
      this.setCapture(m.active === true);
      return undefined;
    }
    if (m.type === 'speakers.status.get') return this.status();
    return undefined;
  }

  private createTracker(adapter: PlatformAdapter): void {
    const platform = adapter.id;
    const t = new MeetTracker({
      adapter,
      root: this.deps.doc,
      now: this.deps.now,
      ...(this.deps.getStyle ? { getStyle: this.deps.getStyle } : {}),
      onParticipants: (participants, at) => {
        if (this.capturing) this.deps.send({ target: 'offscreen', type: 'speakers.signal', signal: { kind: 'participants', platform, at, participants } });
      },
      onSpeaking: (events) => {
        if (this.capturing) this.deps.send({ target: 'offscreen', type: 'speakers.signal', signal: { kind: 'speaking', platform, events } });
      },
      ...(this.deps.log ? { log: this.deps.log } : {}),
      ...(this.deps.createObserver ? { createObserver: this.deps.createObserver } : {}),
    });
    this.tracker = t;
    t.start();
    this.deps.log?.(`tracker on (${platform} call url)`);
  }

  private dropTracker(): void {
    this.tracker?.stop();
    this.tracker = null;
  }
}

/** `?minuvoDebug=1` in the URL, or `localStorage.minuvoDebug = '1'`, or chrome.storage.local `minuvoDebug: true`. */
export function debugRequested(search: string, localStorageValue: string | null, storageValue: unknown): boolean {
  try {
    if (new URLSearchParams(search).get('minuvoDebug') === '1') return true;
  } catch {
    /* ignore */
  }
  return localStorageValue === '1' || storageValue === true || storageValue === '1';
}
