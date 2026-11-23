/**
 * Typed WebSocket client for the P01 protocol (see shared/src/protocol.ts and
 * docs/ARCHITECTURE.md §6.1 / §8).
 *
 * Responsibilities:
 *  - send session.start / session.resume as the first message of every connection
 *  - dispatch parsed ServerMessages (typed per `type`)
 *  - heartbeat: ping every 10 s, pong expected within 5 s, otherwise the connection is lost
 *  - reconnect with backoff (0.5, 1, 2, 4, 8, 10 s ...) until the resume grace period is over
 *  - buffer audio while the session is not ready (≤ 10 s, drop oldest) and report a gap when
 *    audio had to be dropped
 */
import {
  AUDIO_FORMAT,
  PROTOCOL_VERSION,
  WS_PATH,
  type ClientMessage,
  type ErrorInfo,
  type ServerMessage,
  type ServerMessageType,
  type SessionConfigInput,
  type SessionId,
  type SegmentId,
} from '@p01/shared';

/* ------------------------------------------------------------------ */
/* Socket abstraction (lets tests inject a fake)                       */
/* ------------------------------------------------------------------ */

export interface WebSocketLike {
  readonly readyState: number;
  binaryType: string;
  send(data: string | ArrayBufferLike | ArrayBufferView): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
  onerror: ((event: unknown) => void) | null;
}

const WS_OPEN = 1;

export type ConnectionState = 'idle' | 'connecting' | 'connected' | 'reconnecting' | 'closed';

export interface ConnectionEvent {
  state: ConnectionState;
  /** Reconnect attempt number (0 when not reconnecting). */
  attempt: number;
}

/** Client-raised error (never sent by the server), e.g. CONNECTION_LOST. */
export interface ClientErrorEvent {
  error: ErrorInfo;
  fatal: boolean;
}

export interface AudioGapEvent {
  /** Amount of audio that was dropped because it could not be sent in time. */
  durationMs: number;
}

export interface SessionClientOptions {
  url: string;
  createSocket?: (url: string) => WebSocketLike;
  pingIntervalMs?: number;
  pongTimeoutMs?: number;
  reconnectDelaysMs?: readonly number[];
  /** Give up reconnecting after this long (server-side SESSION_RESUME_GRACE_MS). */
  resumeGraceMs?: number;
  maxBufferedAudioMs?: number;
  now?: () => number;
}

export const DEFAULT_PING_INTERVAL_MS = 10_000;
export const DEFAULT_PONG_TIMEOUT_MS = 5_000;
export const DEFAULT_RECONNECT_DELAYS_MS: readonly number[] = [500, 1000, 2000, 4000, 8000, 10_000];
export const DEFAULT_RESUME_GRACE_MS = 60_000;
export const DEFAULT_MAX_BUFFERED_AUDIO_MS = 10_000;
/** 16 kHz * 2 bytes per sample = 32 bytes per millisecond. */
const BYTES_PER_MS = 32;

type Listener<T> = (value: T) => void;

const SERVER_MESSAGE_TYPES: ReadonlySet<string> = new Set<ServerMessageType>([
  'session.started',
  'session.snapshot',
  'transcript.partial',
  'transcript.final',
  'translation.draft',
  'translation.partial',
  'translation.final',
  'translation.failed',
  'status',
  'error',
  'session.ended',
  'notes.live',
  'notes.ready',
  'notes.status',
  'pong',
]);

/** Parses a text frame; returns null for anything that is not a known ServerMessage. */
export function parseServerMessage(raw: unknown): ServerMessage | null {
  if (typeof raw !== 'string') return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) return null;
  const type = (parsed as { type?: unknown }).type;
  if (typeof type !== 'string' || !SERVER_MESSAGE_TYPES.has(type)) return null;
  return parsed as ServerMessage;
}

function toBytes(data: ArrayBuffer | ArrayBufferView): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return new Uint8Array(data);
}

export class SessionClient {
  private readonly url: string;
  private readonly createSocket: (url: string) => WebSocketLike;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly reconnectDelays: readonly number[];
  private readonly resumeGraceMs: number;
  private readonly maxBufferedBytes: number;
  private readonly now: () => number;

  private socket: WebSocketLike | null = null;
  private connection: ConnectionState = 'idle';
  private startMessage: ClientMessage | null = null;
  private session: { id: SessionId; token: string } | null = null;

  /** True after session.started / session.snapshot on the current socket. */
  private ready = false;
  private acceptingAudio = true;
  /** A successful send does not confirm delivery. Keep the intent across reconnects. */
  private endRequested = false;
  private sessionEnded = false;
  private fatalReceived = false;
  private userClosed = false;

  private audioBuffer: Uint8Array[] = [];
  private bufferedBytes = 0;
  private droppedBytes = 0;

  private attempt = 0;
  private disconnectedAt: number | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pongTimer: ReturnType<typeof setTimeout> | null = null;
  private lastRttMs: number | null = null;

  private readonly anyListeners = new Set<Listener<ServerMessage>>();
  private readonly typedListeners = new Map<string, Set<Listener<never>>>();
  private readonly connectionListeners = new Set<Listener<ConnectionEvent>>();
  private readonly gapListeners = new Set<Listener<AudioGapEvent>>();
  private readonly errorListeners = new Set<Listener<ClientErrorEvent>>();

  constructor(options: SessionClientOptions) {
    this.url = options.url;
    this.createSocket = options.createSocket ?? ((url) => new WebSocket(url) as unknown as WebSocketLike);
    this.pingIntervalMs = options.pingIntervalMs ?? DEFAULT_PING_INTERVAL_MS;
    this.pongTimeoutMs = options.pongTimeoutMs ?? DEFAULT_PONG_TIMEOUT_MS;
    this.reconnectDelays = options.reconnectDelaysMs ?? DEFAULT_RECONNECT_DELAYS_MS;
    this.resumeGraceMs = options.resumeGraceMs ?? DEFAULT_RESUME_GRACE_MS;
    this.maxBufferedBytes = (options.maxBufferedAudioMs ?? DEFAULT_MAX_BUFFERED_AUDIO_MS) * BYTES_PER_MS;
    this.now = options.now ?? (() => Date.now());
  }

  /* ---------------- subscriptions ---------------- */

  /** Every server message. Returns an unsubscribe function. */
  onMessage(listener: Listener<ServerMessage>): () => void;
  /** Only messages of one type, typed accordingly. */
  onMessage<T extends ServerMessageType>(
    type: T,
    listener: Listener<Extract<ServerMessage, { type: T }>>,
  ): () => void;
  onMessage(a: unknown, b?: unknown): () => void {
    if (typeof a === 'function') {
      const l = a as Listener<ServerMessage>;
      this.anyListeners.add(l);
      return () => this.anyListeners.delete(l);
    }
    const type = a as string;
    const l = b as Listener<never>;
    let set = this.typedListeners.get(type);
    if (!set) {
      set = new Set();
      this.typedListeners.set(type, set);
    }
    set.add(l);
    return () => set.delete(l);
  }

  onConnection(listener: Listener<ConnectionEvent>): () => void {
    this.connectionListeners.add(listener);
    return () => this.connectionListeners.delete(listener);
  }

  onAudioGap(listener: Listener<AudioGapEvent>): () => void {
    this.gapListeners.add(listener);
    return () => this.gapListeners.delete(listener);
  }

  onClientError(listener: Listener<ClientErrorEvent>): () => void {
    this.errorListeners.add(listener);
    return () => this.errorListeners.delete(listener);
  }

  /* ---------------- public API ---------------- */

  get connectionState(): ConnectionState {
    return this.connection;
  }

  get sessionId(): SessionId | null {
    return this.session?.id ?? null;
  }

  /** Last measured ping round trip, if any. */
  get rttMs(): number | null {
    return this.lastRttMs;
  }

  /** Opens the socket and starts a new session. */
  start(config: SessionConfigInput): void {
    if (this.connection !== 'idle') throw new Error('SessionClient.start() can only be called once');
    this.startMessage = {
      type: 'session.start',
      protocolVersion: PROTOCOL_VERSION,
      config,
      audio: AUDIO_FORMAT,
    };
    this.setConnection('connecting');
    this.openSocket();
  }

  /**
   * Queues one PCM frame (s16le, 16 kHz, mono). Sent immediately when the session is ready,
   * otherwise buffered (≤ maxBufferedAudioMs, oldest dropped).
   */
  sendAudio(data: ArrayBuffer | ArrayBufferView): void {
    if (!this.acceptingAudio || this.connection === 'closed') return;
    const bytes = toBytes(data);
    if (bytes.byteLength === 0 || bytes.byteLength % 2 !== 0) return;
    if (this.ready && this.socket && this.socket.readyState === WS_OPEN) {
      this.socket.send(bytes);
      return;
    }
    this.audioBuffer.push(bytes);
    this.bufferedBytes += bytes.byteLength;
    while (this.bufferedBytes > this.maxBufferedBytes && this.audioBuffer.length > 0) {
      const dropped = this.audioBuffer.shift();
      if (!dropped) break;
      this.bufferedBytes -= dropped.byteLength;
      this.droppedBytes += dropped.byteLength;
    }
  }

  /** User pressed Stop. If offline, the request is sent once the session is resumed. */
  end(): void {
    if (this.endRequested || this.sessionEnded) return;
    this.endRequested = true;
    this.acceptingAudio = false;
    this.audioBuffer = [];
    this.bufferedBytes = 0;
    if (this.ready) this.trySend({ type: 'session.end' });
  }

  /** Ask the server to re-run a failed translation. Returns false if the socket is not open. */
  retryTranslation(segmentId: SegmentId): boolean {
    return this.trySend({ type: 'translation.retry', segmentId });
  }

  /** Closes the connection for good (no reconnect). */
  close(): void {
    this.userClosed = true;
    this.clearReconnectTimer();
    this.stopHeartbeat();
    const socket = this.socket;
    this.socket = null;
    this.ready = false;
    if (socket) {
      detach(socket);
      try {
        socket.close(1000, 'client closed');
      } catch {
        /* ignore */
      }
    }
    this.setConnection('closed');
  }

  /* ---------------- socket handling ---------------- */

  private openSocket(): void {
    const socket = this.createSocket(this.url);
    socket.binaryType = 'arraybuffer';
    this.socket = socket;
    this.ready = false;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.setConnection('connected');
      if (this.session) {
        this.trySend({
          type: 'session.resume',
          protocolVersion: PROTOCOL_VERSION,
          sessionId: this.session.id,
          resumeToken: this.session.token,
        });
      } else if (this.startMessage) {
        this.trySend(this.startMessage);
      }
      this.startHeartbeat();
    };
    socket.onmessage = (event) => {
      if (this.socket !== socket) return;
      const message = parseServerMessage(event.data);
      if (message) this.handleMessage(message);
    };
    socket.onerror = () => {
      /* a close event always follows; handled there */
    };
    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.handleSocketClosed();
    };
  }

  private handleMessage(message: ServerMessage): void {
    switch (message.type) {
      case 'session.started':
        this.session = { id: message.sessionId, token: message.resumeToken };
        this.becomeReady();
        break;
      case 'session.snapshot':
        this.attempt = 0;
        this.disconnectedAt = null;
        if (message.state === 'active' || message.state === 'detached') {
          this.becomeReady();
        } else {
          this.ready = false;
          this.acceptingAudio = false;
          this.sessionEnded = message.state === 'ended' || message.state === 'failed';
        }
        break;
      case 'pong':
        this.clearPongTimer();
        this.lastRttMs = Math.max(0, this.now() - message.t);
        break;
      case 'error':
        if (message.fatal) this.fatalReceived = true;
        break;
      case 'session.ended':
        this.sessionEnded = true;
        this.ready = false;
        this.acceptingAudio = false;
        break;
      default:
        break;
    }
    for (const listener of [...this.anyListeners]) listener(message);
    const typed = this.typedListeners.get(message.type);
    if (typed) for (const listener of [...typed]) (listener as Listener<ServerMessage>)(message);
  }

  private becomeReady(): void {
    this.ready = true;
    this.flushAudio();
    if (this.endRequested) this.trySend({ type: 'session.end' });
  }

  private flushAudio(): void {
    const socket = this.socket;
    if (!socket || socket.readyState !== WS_OPEN) return;
    if (this.droppedBytes > 0) {
      const durationMs = Math.round(this.droppedBytes / BYTES_PER_MS);
      this.droppedBytes = 0;
      for (const listener of [...this.gapListeners]) listener({ durationMs });
    }
    const frames = this.audioBuffer;
    this.audioBuffer = [];
    this.bufferedBytes = 0;
    if (!this.acceptingAudio) return;
    for (const frame of frames) socket.send(frame);
  }

  private handleSocketClosed(): void {
    this.stopHeartbeat();
    this.socket = null;
    this.ready = false;

    if (this.userClosed || this.connection === 'closed') {
      this.setConnection('closed');
      return;
    }
    if (this.fatalReceived || this.sessionEnded) {
      // The session is over (or the server refused it): nothing to resume.
      this.setConnection('closed');
      return;
    }
    if (!this.session) {
      // Never got a session.started: report instead of silently retrying a start.
      this.setConnection('closed');
      this.raiseConnectionLost(true);
      return;
    }
    this.scheduleReconnect();
  }

  private scheduleReconnect(): void {
    const now = this.now();
    if (this.disconnectedAt === null) this.disconnectedAt = now;
    const delay =
      this.reconnectDelays[Math.min(this.attempt, this.reconnectDelays.length - 1)] ?? 10_000;
    if (now - this.disconnectedAt + delay > this.resumeGraceMs) {
      this.setConnection('closed');
      this.raiseConnectionLost(true);
      return;
    }
    this.attempt += 1;
    this.setConnection('reconnecting');
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.userClosed) return;
      this.openSocket();
    }, delay);
  }

  private raiseConnectionLost(fatal: boolean): void {
    const error: ErrorInfo = {
      code: 'CONNECTION_LOST',
      message: 'Connection to the server was lost.',
      retryable: true,
    };
    for (const listener of [...this.errorListeners]) listener({ error, fatal });
  }

  /* ---------------- heartbeat ---------------- */

  private startHeartbeat(): void {
    this.stopHeartbeat();
    this.pingTimer = setInterval(() => {
      if (!this.socket || this.socket.readyState !== WS_OPEN) return;
      if (this.pongTimer === null) {
        this.pongTimer = setTimeout(() => this.handleConnectionLost(), this.pongTimeoutMs);
      }
      this.trySend({ type: 'ping', t: this.now() });
    }, this.pingIntervalMs);
  }

  private stopHeartbeat(): void {
    if (this.pingTimer !== null) clearInterval(this.pingTimer);
    this.pingTimer = null;
    this.clearPongTimer();
  }

  private clearPongTimer(): void {
    if (this.pongTimer !== null) clearTimeout(this.pongTimer);
    this.pongTimer = null;
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  /** Missed pong: drop the socket and follow the normal close path. */
  private handleConnectionLost(): void {
    this.pongTimer = null;
    const socket = this.socket;
    if (!socket) return;
    detach(socket);
    try {
      socket.close(4000, 'pong timeout');
    } catch {
      /* ignore */
    }
    this.handleSocketClosed();
  }

  /* ---------------- helpers ---------------- */

  private trySend(message: ClientMessage): boolean {
    const socket = this.socket;
    if (!socket || socket.readyState !== WS_OPEN) return false;
    socket.send(JSON.stringify(message));
    return true;
  }

  private setConnection(state: ConnectionState): void {
    this.connection = state;
    const event: ConnectionEvent = { state, attempt: state === 'reconnecting' ? this.attempt : 0 };
    for (const listener of [...this.connectionListeners]) listener(event);
  }
}

function detach(socket: WebSocketLike): void {
  socket.onopen = null;
  socket.onmessage = null;
  socket.onclose = null;
  socket.onerror = null;
}

/** ws:// or wss:// URL for the current page origin. */
export function defaultWsUrl(
  loc: { protocol: string; host: string } = window.location,
  path: string = WS_PATH,
): string {
  return `${loc.protocol === 'https:' ? 'wss:' : 'ws:'}//${loc.host}${path}`;
}
