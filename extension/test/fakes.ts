import type { BackgroundDeps } from '../src/background/controller';
import type { AudioContextLike, CaptureDeps, MediaStreamLike, WorkletNodeLike } from '../src/offscreen/capture';
import type { SocketLike, Timers } from '../src/offscreen/live-connection';

export const MEET_URL = 'https://meet.google.com/abc-defg-hij';

/** Records calls in order across all fakes. */
export class CallLog {
  readonly calls: string[] = [];
  add(c: string): void {
    this.calls.push(c);
  }
}

export function fakeBackground(log: CallLog, opts: { url?: string; captureFails?: boolean; token?: string | null; noticeVersion?: string | null; settings?: Record<string, unknown> } = {}) {
  let offscreenExists = false;
  const sent: unknown[] = [];
  const store: Record<string, unknown> = { ...(opts.settings ? { settings: opts.settings } : {}) };
  const panelOptions: Array<{ tabId: number; enabled: boolean }> = [];
  const deps: BackgroundDeps = {
    tabCapture: {
      getMediaStreamId: async ({ targetTabId }) => {
        log.add(`streamId:${targetTabId}`);
        if (opts.captureFails) throw new Error('Extension has not been invoked for the current page');
        return 'stream-123';
      },
    },
    offscreen: {
      createDocument: async () => {
        log.add('offscreen.create');
        offscreenExists = true;
      },
    },
    runtime: {
      getURL: (p) => `chrome-extension://id/${p}`,
      getContexts: async () => (offscreenExists ? [{ contextType: 'OFFSCREEN_DOCUMENT' }] : []),
      sendMessage: async (m) => {
        log.add(`send:${m.type}`);
        sent.push(m);
      },
    },
    sidePanel: {
      setOptions: async (o) => {
        panelOptions.push({ tabId: o.tabId, enabled: o.enabled });
      },
      open: async ({ tabId }) => {
        log.add(`panel.open:${tabId}`);
      },
    },
    tabs: {
      get: async (id) => ({ id, url: opts.url ?? MEET_URL }),
      create: async ({ url }) => {
        log.add(`tab.create:${url}`);
      },
    },
    tokens: { getToken: async () => (opts.token === undefined ? 'tok-abc' : opts.token) },
    storage: {
      get: async (k) => ({ [k as string]: store[k as string] }),
      set: async (items) => void Object.assign(store, items),
    },
    backendUrl: 'http://127.0.0.1:8787',
    fetchNoticeVersion: async () => (opts.noticeVersion === undefined ? '2026-12-02.1' : opts.noticeVersion),
    now: () => Date.parse('2026-12-17T10:00:00.000Z'),
    setTimeout: () => undefined,
  };
  return { deps, sent, panelOptions, store };
}

export class FakeSocket implements SocketLike {
  readyState = 0;
  binaryType = 'blob';
  readonly sent: Array<string | ArrayBuffer> = [];
  onopen: (() => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason: string }) => void) | null = null;
  onerror: (() => void) | null = null;

  constructor(
    readonly url: string,
    private readonly log?: CallLog,
  ) {}

  send(data: string | ArrayBuffer): void {
    this.sent.push(data);
    if (this.log) this.log.add(typeof data === 'string' ? `ws:${(JSON.parse(data) as { type: string }).type}` : 'ws:binary');
  }
  close(): void {
    this.readyState = 3;
  }
  /* test drivers */
  open(): void {
    this.readyState = 1;
    this.onopen?.();
  }
  receive(msg: unknown): void {
    this.onmessage?.({ data: JSON.stringify(msg) });
  }
  drop(): void {
    this.readyState = 3;
    this.onclose?.({ code: 1006, reason: '' });
  }
  texts(): Array<{ type: string } & Record<string, unknown>> {
    return this.sent.filter((d): d is string => typeof d === 'string').map((d) => JSON.parse(d));
  }
  binaries(): ArrayBuffer[] {
    return this.sent.filter((d): d is ArrayBuffer => typeof d !== 'string');
  }
}

/** Manual clock and timers. */
export class FakeTimers implements Timers {
  t = 1_000_000;
  private seq = 0;
  private readonly tasks = new Map<number, { at: number; fn: () => void; every?: number }>();
  setTimeout(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.tasks.set(id, { at: this.t + ms, fn });
    return id;
  }
  clearTimeout(h: unknown): void {
    this.tasks.delete(h as number);
  }
  setInterval(fn: () => void, ms: number): unknown {
    const id = ++this.seq;
    this.tasks.set(id, { at: this.t + ms, fn, every: ms });
    return id;
  }
  clearInterval(h: unknown): void {
    this.tasks.delete(h as number);
  }
  now(): number {
    return this.t;
  }
  advance(ms: number): void {
    const end = this.t + ms;
    for (;;) {
      const next = [...this.tasks.entries()].filter(([, v]) => v.at <= end).sort((a, b) => a[1].at - b[1].at)[0];
      if (!next) break;
      const [id, task] = next;
      this.t = task.at;
      if (task.every) task.at += task.every;
      else this.tasks.delete(id);
      task.fn();
    }
    this.t = end;
  }
}

export interface FakeAudio {
  deps: CaptureDeps;
  worklet: WorkletNodeLike;
  stopped: string[];
  connections: string[];
}

/** Fake getUserMedia / Web Audio. `tabFails` / `micDenied` simulate permission problems. */
export function fakeAudio(log?: CallLog, opts: { tabFails?: boolean; micDenied?: boolean } = {}): FakeAudio {
  const stopped: string[] = [];
  const connections: string[] = [];
  const stream = (name: string): MediaStreamLike & { name: string } => ({ name, getTracks: () => [{ stop: () => stopped.push(name) }] });
  const worklet: WorkletNodeLike = {
    port: { onmessage: null },
    connect: () => connections.push('worklet->sink'),
    disconnect: () => undefined,
  };
  const ctx: AudioContextLike = {
    destination: 'destination',
    audioWorklet: { addModule: async () => undefined },
    createMediaStreamSource: (s) => ({
      connect: (t: unknown) => connections.push(`${(s as unknown as { name: string }).name}->${t === 'destination' ? 'destination' : 'worklet'}`),
      disconnect: () => undefined,
    }),
    createGain: () => ({ gain: { value: 1 }, connect: () => connections.push('sink->destination'), disconnect: () => undefined }),
    close: async () => undefined,
  };
  const deps: CaptureDeps = {
    getUserMedia: async (c) => {
      const isTab = JSON.stringify(c).includes('chromeMediaSource');
      log?.add(isTab ? 'gum:tab' : 'gum:mic');
      if (isTab && opts.tabFails) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      if (!isTab && opts.micDenied) throw Object.assign(new Error('denied'), { name: 'NotAllowedError' });
      return stream(isTab ? 'tab' : 'mic');
    },
    createContext: () => ctx,
    createWorkletNode: () => worklet,
    workletUrl: 'worklet.js',
  };
  return { deps, worklet, stopped, connections };
}
