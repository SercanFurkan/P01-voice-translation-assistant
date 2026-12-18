import type { MeetClientMessage } from '../meet/contract';
import {
  AUDIO_FORMAT,
  LATEST_PROTOCOL_VERSION,
  type ClientMessage,
  type ProtocolVersion,
  type ServerMessageV3,
  type SessionConfigInput,
} from '@p01/shared';

/** The parts of WebSocket we use (fakes in tests). */
export interface SocketLike {
  readonly readyState: number;
  binaryType: string;
  send(data: string | ArrayBuffer): void;
  close(code?: number, reason?: string): void;
  onopen: (() => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason: string }) => void) | null;
  onerror: (() => void) | null;
}

export type SocketFactory = (url: string) => SocketLike;

export type ConnectionPhase = 'connecting' | 'live' | 'reconnecting' | 'ending' | 'ended' | 'failed';

export interface Timers {
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  setInterval(fn: () => void, ms: number): unknown;
  clearInterval(handle: unknown): void;
  now(): number;
}

export const realTimers: Timers = {
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
  setInterval: (fn, ms) => setInterval(fn, ms),
  clearInterval: (h) => clearInterval(h as ReturnType<typeof setInterval>),
  now: () => Date.now(),
};

const OPEN = 1;
/** ≤ 10 s of audio is buffered while offline (ARCHITECTURE §8); 100 ms frames. */
export const MAX_BUFFERED_FRAMES = 100;
export const PING_INTERVAL_MS = 10_000;
export const RECONNECT_DELAYS_MS = [500, 1000, 2000, 4000, 8000, 10_000] as const;
/** Stop trying after the server's default resume grace (SESSION_RESUME_GRACE_MS). */
export const RECONNECT_GIVE_UP_MS = 120_000;

export interface LiveConnectionOptions {
  url: string;
  token: string;
  config: SessionConfigInput;
  createSocket: SocketFactory;
  onMessage: (msg: ServerMessageV3) => void;
  onPhase: (phase: ConnectionPhase) => void;
  /** Frames dropped because the offline buffer was full. */
  onDropped?: (count: number) => void;
  /** The session is live on a socket (after session.started or session.snapshot, also after a resume). */
  onActive?: () => void;
  /** The socket that carried the session closed (a reconnect follows unless the meeting is over). */
  onLost?: () => void;
  /** The socket closed before the session started: a user-facing (Turkish) reason, shown next to the failed state. */
  onFailure?: (code: string, text: string) => void;
  /** Quick reachability check of the backend HTTP API (distinguishes "server down" from "upgrade refused"). */
  probeServer?: () => Promise<boolean>;
  timers?: Timers;
}

export const SERVER_DOWN_TEXT =
  'Minuvo sunucusuna bağlanılamadı. Sunucu çalışıyor mu? scripts\\start.cmd ile başlatın.';
export const ORIGIN_REFUSED_TEXT =
  'Sunucu çalışıyor ama eklentinin bağlantısını kabul etmedi. .env içindeki ALLOWED_ORIGINS eklentiye izin vermiyor olabilir: ' +
  'satıra ,chrome-extension://ipamjgmklnicjihomadkbgkhpfbbmipj ekleyin ya da satırı silin, sonra sunucuyu yeniden başlatın.';
export const CONNECT_FAILED_TEXT =
  'Minuvo sunucusuna bağlanılamadı. Sunucu çalışıyor mu (scripts\\start.cmd)? Çalışıyorsa .env içindeki ALLOWED_ORIGINS eklentiye izin vermiyor olabilir: ' +
  'satıra ,chrome-extension://ipamjgmklnicjihomadkbgkhpfbbmipj ekleyin ya da satırı silin.';

/**
 * One meeting over /ws (ARCHITECTURE §6.1, §8, §14.5): `auth {token}` first, then session.start (or session.resume
 * after a reconnect), then binary PCM frames. Heartbeat, backoff reconnect, ≤ 10 s offline audio buffer.
 */
export class LiveConnection {
  private socket: SocketLike | null = null;
  private phase: ConnectionPhase = 'connecting';
  private sessionId: string | null = null;
  private resumeToken: string | null = null;
  private version: ProtocolVersion = LATEST_PROTOCOL_VERSION;
  private active = false;
  private endRequested = false;
  private buffer: ArrayBuffer[] = [];
  private attempt = 0;
  private offlineSince: number | null = null;
  private pingTimer: unknown = null;
  private retryTimer: unknown = null;
  private readonly timers: Timers;

  constructor(private readonly opts: LiveConnectionOptions) {
    this.timers = opts.timers ?? realTimers;
  }

  get currentPhase(): ConnectionPhase {
    return this.phase;
  }

  get bufferedFrames(): number {
    return this.buffer.length;
  }

  connect(): void {
    this.open();
  }

  sendAudio(frame: ArrayBuffer): void {
    if (this.phase === 'ended' || this.phase === 'failed' || this.endRequested) return;
    if (this.active && this.socket?.readyState === OPEN) {
      this.socket.send(frame);
      return;
    }
    this.buffer.push(frame);
    if (this.buffer.length > MAX_BUFFERED_FRAMES) {
      const dropped = this.buffer.length - MAX_BUFFERED_FRAMES;
      this.buffer.splice(0, dropped);
      this.opts.onDropped?.(dropped);
    }
  }

  /**
   * Sends a Meet speaker message (protocol v3 only; a v2 fallback never sends it). false = not sent.
   * The caller decides whether it may be sent at all (server feature gate); this only checks the transport.
   */
  sendMeet(msg: MeetClientMessage): boolean {
    if (this.version < 3 || !this.active || this.socket?.readyState !== OPEN) return false;
    this.socket.send(JSON.stringify(msg));
    return true;
  }

  /** User pressed Stop (or left the meeting). The socket stays open for the final notes. */
  end(): void {
    if (this.endRequested || this.phase === 'ended' || this.phase === 'failed') return;
    this.endRequested = true;
    this.setPhase('ending');
    if (this.active && this.socket?.readyState === OPEN) this.send({ type: 'session.end' });
    // Otherwise sent right after the session is (re)established.
  }

  /** Tear everything down (offscreen document closing). */
  close(): void {
    this.stopTimers();
    this.socket?.close(1000, 'closed');
    this.socket = null;
  }

  private open(): void {
    const s = this.opts.createSocket(this.opts.url);
    s.binaryType = 'arraybuffer';
    this.socket = s;
    s.onopen = () => {
      // Tokens never go in the URL: first frame is auth (§14.5).
      this.send({ type: 'auth', token: this.opts.token });
      if (this.sessionId && this.resumeToken) {
        this.send({ type: 'session.resume', protocolVersion: this.version, sessionId: this.sessionId, resumeToken: this.resumeToken });
      } else {
        this.send({ type: 'session.start', protocolVersion: this.version, config: this.opts.config, audio: { ...AUDIO_FORMAT } });
      }
      this.pingTimer = this.timers.setInterval(() => this.send({ type: 'ping', t: this.timers.now() }), PING_INTERVAL_MS);
    };
    s.onmessage = (ev) => {
      if (typeof ev.data !== 'string') return;
      let msg: ServerMessageV3;
      try {
        msg = JSON.parse(ev.data) as ServerMessageV3;
      } catch {
        return;
      }
      this.onServerMessage(msg);
    };
    s.onclose = () => this.onSocketClosed(s);
    s.onerror = () => {
      /* onclose follows */
    };
  }

  private onServerMessage(msg: ServerMessageV3): void {
    switch (msg.type) {
      case 'session.started':
        this.sessionId = msg.sessionId;
        this.resumeToken = msg.resumeToken;
        this.becomeActive();
        break;
      case 'session.snapshot':
        this.sessionId = msg.sessionId;
        this.becomeActive();
        break;
      case 'session.ended':
        this.active = false;
        this.buffer = [];
        this.setPhase('ended');
        break;
      case 'error':
        // A v2-only server refuses v3: retry the same start/resume on a fresh socket speaking v2 (not shown to anyone).
        if (msg.fatal && msg.error.code === 'UNSUPPORTED_PROTOCOL_VERSION' && this.version > 2 && !this.active) {
          this.fallBackToV2();
          return;
        }
        if (msg.fatal) {
          this.active = false;
          this.setPhase('failed');
          this.stopTimers();
        }
        break;
      default:
        break;
    }
    this.opts.onMessage(msg);
  }

  private fallBackToV2(): void {
    const old = this.socket;
    this.version = 2;
    if (this.pingTimer !== null) this.timers.clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (old) {
      old.onclose = null;
      old.onmessage = null;
      old.close(1000, 'retry with protocol 2');
    }
    this.open();
  }

  private becomeActive(): void {
    this.active = true;
    this.attempt = 0;
    this.offlineSince = null;
    if (this.endRequested) {
      this.send({ type: 'session.end' });
      this.buffer = [];
      return;
    }
    this.setPhase('live');
    const pending = this.buffer;
    this.buffer = [];
    for (const f of pending) this.socket?.send(f);
    this.opts.onActive?.();
  }

  private onSocketClosed(s: SocketLike): void {
    if (s !== this.socket) return;
    const wasActive = this.active;
    this.active = false;
    if (wasActive) this.opts.onLost?.();
    if (this.pingTimer !== null) this.timers.clearInterval(this.pingTimer);
    this.pingTimer = null;
    if (this.phase === 'ended' || this.phase === 'failed') return;
    // Never started: nothing to resume, report failure.
    if (!this.sessionId) {
      void this.failBeforeStart();
      return;
    }
    this.offlineSince ??= this.timers.now();
    if (this.timers.now() - this.offlineSince > RECONNECT_GIVE_UP_MS) {
      this.setPhase('failed');
      return;
    }
    if (!this.endRequested) this.setPhase('reconnecting');
    const delay = RECONNECT_DELAYS_MS[Math.min(this.attempt, RECONNECT_DELAYS_MS.length - 1)]!;
    this.attempt++;
    this.retryTimer = this.timers.setTimeout(() => this.open(), delay);
  }

  /** Never started: say why (a refused upgrade is only an error + close 1006 in a browser), then fail. */
  private async failBeforeStart(): Promise<void> {
    let text = CONNECT_FAILED_TEXT;
    if (this.opts.probeServer) {
      try {
        text = (await this.opts.probeServer()) ? ORIGIN_REFUSED_TEXT : SERVER_DOWN_TEXT;
      } catch {
        text = SERVER_DOWN_TEXT;
      }
    }
    if (this.phase === 'ended' || this.phase === 'failed') return;
    this.opts.onFailure?.('CONNECT_FAILED', text);
    this.setPhase('failed');
  }

  private send(msg: ClientMessage): void {
    if (this.socket?.readyState === OPEN) this.socket.send(JSON.stringify(msg));
  }

  private setPhase(p: ConnectionPhase): void {
    if (this.phase === p) return;
    this.phase = p;
    this.opts.onPhase(p);
  }

  private stopTimers(): void {
    if (this.pingTimer !== null) this.timers.clearInterval(this.pingTimer);
    if (this.retryTimer !== null) this.timers.clearTimeout(this.retryTimer);
    this.pingTimer = null;
    this.retryTimer = null;
  }
}
