import type { IncomingMessage, Server } from 'node:http';
import type { Socket } from 'node:net';
import type { Duplex } from 'node:stream';
import { WebSocketServer, type RawData, type WebSocket } from 'ws';
import {
  type AuthUser,
  MAX_AUDIO_FRAME_BYTES,
  MAX_TEXT_MESSAGE_BYTES,
  WS_PATH,
  type ErrorCode,
  type ErrorInfo,
  type ProtocolVersion,
  type SessionConfig,
  type ServerMessageV3,
} from '@p01/shared';
import { AuthError } from '../auth/service';
import type { AppContext } from '../context';
import { errorInfo, toErrorInfo } from '../errors';
import { consentRecord } from '../consent/notices';
import { canAccessSession } from '../http/access';
import { isClosingAfterBodyError } from '../http/body';
import { clientIp, ipLimitKey, userFromRequest } from '../http/auth';
import type { Session } from '../session/session';
import type { ClientSink, SendOptions } from '../session/types';
import { MeetingMessageBudget } from './meeting-guards';
import { levelsRejectionMessage, parseClientMessage } from './guards';
import { DEFAULT_HEARTBEAT, startHeartbeat, type HeartbeatOptions } from './heartbeat';
import { toV2 } from './v2-projection';

export interface GatewayOptions {
  heartbeat?: HeartbeatOptions;
}

/** WS close codes used when the server closes after a fatal error. */
function closeCodeFor(code: ErrorCode): number {
  switch (code) {
    case 'INTERNAL_ERROR':
    case 'STORAGE_FAILED':
      return 1011;
    case 'STT_UNAVAILABLE':
    case 'STT_AUTH_FAILED':
    case 'STT_QUOTA_EXCEEDED':
    case 'STT_RATE_LIMITED':
    case 'STT_STREAM_DROPPED':
    case 'STT_BAD_REQUEST':
      return 1011;
    default:
      return 1008;
  }
}

/** Accepts `/ws` upgrades and wires each socket to a {@link Connection}. */
export class WsGateway {
  private readonly wss: WebSocketServer;
  private readonly connections = new Set<Connection>();
  private readonly heartbeat: HeartbeatOptions;
  /** Open (and opening) sockets per ipLimitKey (ARCHITECTURE §21.6). Memory only; no address is ever logged. */
  private readonly perIp = new Map<string, number>();
  private readonly perIpWarnedAt = new Map<string, number>();

  constructor(
    private readonly app: AppContext,
    options: GatewayOptions = {},
  ) {
    this.heartbeat = options.heartbeat ?? DEFAULT_HEARTBEAT;
    // Our own size checks produce protocol errors; this is only the hard ceiling against abuse.
    this.wss = new WebSocketServer({ noServer: true, maxPayload: MAX_TEXT_MESSAGE_BYTES * 2 });
  }

  attach(server: Server): void {
    server.on('upgrade', (req, socket, head) => this.handleUpgrade(req, socket, head));
  }

  /** Close every socket (code 1001 "going away"). */
  closeAll(reason: string): void {
    for (const c of [...this.connections]) c.closeSocket(1001, reason);
    this.wss.close();
  }

  /**
   * Push a server message to every open protocol-v3 connection of `userId` (export job updates, ARCHITECTURE §18.5).
   * v2 connections and other users never see it. Returns how many sockets received it.
   */
  sendToUser(userId: string, message: ServerMessageV3): number {
    let sent = 0;
    for (const c of this.connections) if (c.deliverToUser(userId, message)) sent++;
    return sent;
  }

  /** Close every socket of `userId` with 1008 (account deleted, ARCHITECTURE §20.12). Returns how many were closed. */
  closeUser(userId: string, reason: string): number {
    let closed = 0;
    for (const c of [...this.connections]) if (c.closeIfUser(userId, 1008, reason)) closed++;
    return closed;
  }

  get connectionCount(): number {
    return this.connections.size;
  }

  /** At most one warning per key per minute; the key (derived from the address) is not logged. */
  private warnPerIp(key: string): void {
    const now = Date.now();
    const last = this.perIpWarnedAt.get(key);
    if (last !== undefined && now - last < 60_000) return;
    if (this.perIpWarnedAt.size > 10_000) this.perIpWarnedAt.clear();
    this.perIpWarnedAt.set(key, now);
    this.app.log.warn('ws per-ip limit');
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    // An upgrade pipelined behind a 413 + `Connection: close` (sent during its lingering close) is dropped before any
    // check, log line or metric: it is not a real connection attempt. One body-free line, like the HTTP guard in app.ts.
    if (isClosingAfterBodyError(socket as Socket)) {
      this.app.log.warn('request after 413 dropped', { kind: 'upgrade' });
      socket.destroy();
      return;
    }
    let path = '';
    try {
      path = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      /* fallthrough: rejected below */
    }
    if (path !== WS_PATH) {
      reject(socket, 404, 'Not Found');
      return;
    }
    if (this.app.health.draining) {
      this.app.metrics.wsRejected('draining');
      reject(socket, 503, 'Service Unavailable', { 'Retry-After': '5' });
      return;
    }
    const origin = req.headers.origin;
    // Browsers always send Origin; non-browser clients (tests, curl) don't. The server only binds to loopback.
    if (origin !== undefined && !this.app.config.allowedOrigins.includes(origin.replace(/\/+$/, ''))) {
      this.app.log.warn('ws origin rejected', { origin });
      this.app.metrics.wsRejected('origin');
      reject(socket, 403, 'Forbidden');
      return;
    }
    const ipKey = ipLimitKey(clientIp(req, this.app.config.trustProxy));
    if ((this.perIp.get(ipKey) ?? 0) >= this.app.config.wsConnectionsPerIp) {
      this.app.metrics.wsRejected('perIp');
      this.warnPerIp(ipKey);
      reject(socket, 429, 'Too Many Requests', { 'Retry-After': '10' });
      return;
    }
    // §14.5: browsers on a web origin authenticate with the session cookie at the upgrade. Extension pages and
    // non-browser clients send `auth {token}` as their first message instead (tokens never go in the URL).
    const cookieUser = userFromRequest(req, this.app.auth);
    const extension = origin !== undefined && origin.startsWith('chrome-extension://');
    const webOrigin = origin !== undefined && /^https?:\/\//i.test(origin);
    if (this.app.config.authRequired && !cookieUser && webOrigin) {
      this.app.metrics.wsRejected('unauthenticated');
      reject(socket, 401, 'Unauthorized');
      return;
    }
    // Counted from now until the socket is gone, so concurrent upgrades cannot slip past the limit.
    this.perIp.set(ipKey, (this.perIp.get(ipKey) ?? 0) + 1);
    let released = false;
    const release = (): void => {
      if (released) return;
      released = true;
      const left = (this.perIp.get(ipKey) ?? 1) - 1;
      if (left <= 0) this.perIp.delete(ipKey);
      else this.perIp.set(ipKey, left);
    };
    socket.once('close', release);
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      const connection = new Connection(ws, this.app, this.heartbeat, () => this.connections.delete(connection), {
        user: cookieUser,
        tokenRequired: extension,
      });
      this.connections.add(connection);
    });
  }
}

function reject(socket: Duplex, status: number, text: string, headers: Record<string, string> = {}): void {
  const extra = Object.entries(headers).map(([k, v]) => `${k}: ${v}\r\n`).join('');
  socket.write(`HTTP/1.1 ${status} ${text}\r\nConnection: close\r\n${extra}Content-Length: 0\r\n\r\n`);
  socket.destroy();
}

/** State and message routing for one browser socket. A connection holds at most one session. */
interface ConnectionAuth {
  /** Cookie user from the upgrade, replaced by the token user after `auth`. */
  user: AuthUser | null;
  /** Extension origins must send `auth` before session.start / session.resume (cookie not accepted). */
  tokenRequired: boolean;
}

class Connection implements ClientSink {
  private session: Session | null = null;
  private starting = false;
  private tokenAuthed = false;
  /** Protocol version of this socket: set by the first successful session.start/resume. Until then it is v2. */
  private version: ProtocolVersion = 2;
  /** meeting.participants / meeting.speaking budget of this connection (§16.5). */
  private readonly meetingBudget = new MeetingMessageBudget();
  private readonly stopHeartbeat: () => void;

  constructor(
    private readonly ws: WebSocket,
    private readonly app: AppContext,
    heartbeat: HeartbeatOptions,
    private readonly onGone: () => void,
    private readonly auth: ConnectionAuth,
  ) {
    this.stopHeartbeat = startHeartbeat(ws, heartbeat);
    ws.on('message', (data, isBinary) => {
      void this.onMessage(data, isBinary).catch((err: unknown) => {
        this.app.log.error('ws message handler failed', { err });
        this.sendError(errorInfo('INTERNAL_ERROR', 'Internal server error.', true), false);
      });
    });
    ws.on('close', () => this.onClose());
    ws.on('error', (err) => this.app.log.warn('ws error', { err }));
  }

  /* ---- ClientSink ---- */

  /** The session's v3 config as last announced (session.started / session.snapshot), for the v2 projection. */
  private fullConfig: SessionConfig | undefined;

  send(message: ServerMessageV3, options: SendOptions = {}): void {
    if (this.ws.readyState !== this.ws.OPEN) return;
    if (options.v3Only === true && this.version !== 3) return;
    // v2 sockets get the whitelist projection (ARCHITECTURE §17.1); v3 sockets get the message unchanged.
    // The projection needs the session's v3 config (extra languages). `this.session` is set only after start/resume
    // returned, but the first message (session.started / session.snapshot) is sent while they run: it carries the config itself.
    if (message.type === 'session.started' || message.type === 'session.snapshot') this.fullConfig = message.config;
    const config = this.fullConfig ?? this.session?.config;
    const out =
      this.version === 3
        ? message
        : toV2(message, {
            extraLanguages: config?.extraTargetLanguages ?? [],
            ...(config?.notesLanguages[0] !== undefined ? { primaryNotesLanguage: config.notesLanguages[0] } : {}),
          });
    if (out === null) return;
    this.ws.send(JSON.stringify(out));
  }

  /** True when the message was written: the cookie/token user is `userId`, the socket speaks v3 and is open. */
  deliverToUser(userId: string, message: ServerMessageV3): boolean {
    if (this.auth.user?.id !== userId || this.version !== 3 || this.ws.readyState !== this.ws.OPEN) return false;
    this.send(message);
    return true;
  }

  closeIfUser(userId: string, code: number, reason: string): boolean {
    if (this.auth.user?.id !== userId) return false;
    this.closeSocket(code, reason);
    return true;
  }

  close(code: number, reason: string): void {
    this.closeSocket(code, reason);
  }

  closeSocket(code: number, reason: string): void {
    if (this.ws.readyState === this.ws.OPEN || this.ws.readyState === this.ws.CONNECTING) {
      // Close reasons are limited to 123 bytes.
      this.ws.close(code, reason.slice(0, 100));
    }
  }

  /* ---- incoming ---- */

  private async onMessage(data: RawData, isBinary: boolean): Promise<void> {
    if (isBinary) {
      this.onAudio(data);
      return;
    }
    const text = rawToString(data);
    const parsed = parseClientMessage(text, this.version);
    if (!parsed.ok) {
      this.sendError(parsed.error, parsed.fatal);
      return;
    }
    const msg = parsed.message;
    switch (msg.type) {
      case 'ping':
        this.send({ type: 'pong', t: msg.t, serverTime: Date.now() });
        return;

      case 'auth': {
        if (this.session || this.starting) {
          this.sendError(errorInfo('INVALID_STATE', 'auth must be sent before session.start.'), false);
          return;
        }
        try {
          this.auth.user = this.app.auth.verifyExtensionToken(msg.token);
          this.tokenAuthed = true;
        } catch (err) {
          const code = err instanceof AuthError ? err.code : 'UNAUTHENTICATED';
          this.sendError(errorInfo(code, err instanceof AuthError ? err.message : 'Authentication failed.'), true);
        }
        return;
      }

      case 'session.start': {
        if (this.session || this.starting) {
          this.sendError(errorInfo('INVALID_STATE', 'A session is already running on this connection.'), false);
          return;
        }
        if (!this.authenticatedEnough()) return;
        if (this.app.config.requireConsent && !msg.config.consent) {
          this.sendError(errorInfo('CONSENT_REQUIRED', 'Confirm that the participants were informed before starting.'), true);
          return;
        }
        this.starting = true;
        // The session announces itself through this sink while it opens, so the version must be known by then.
        this.version = msg.protocolVersion;
        try {
          const userId = this.auth.user?.id ?? null;
          const consent = msg.config.consent ? consentRecord(msg.config.consent, userId) : null;
          const session = await this.app.sessions.start(msg.config, this, userId, consent, this.auth.user?.name ?? null);
          if (this.ws.readyState === this.ws.OPEN) this.session = session;
          else session.detach(this);
        } catch (err) {
          this.version = 2;
          this.app.log.warn('session start failed', { err });
          this.sendError(toErrorInfo(err), true);
        } finally {
          this.starting = false;
        }
        return;
      }

      case 'session.resume': {
        if (this.session || this.starting) {
          this.sendError(errorInfo('INVALID_STATE', 'A session is already running on this connection.'), false);
          return;
        }
        if (!this.authenticatedEnough()) return;
        this.version = msg.protocolVersion;
        try {
          const user = this.auth.user;
          const authRequired = this.app.config.authRequired;
          this.session = this.app.sessions.resume(msg.sessionId, msg.resumeToken, this, (ownerId) =>
            canAccessSession(ownerId, user, authRequired),
          );
        } catch (err) {
          this.version = 2;
          this.sendError(toErrorInfo(err), true);
        }
        return;
      }

      case 'audio.levels': {
        // A hint only: before a session exists, or after it ended, it is silently ignored. Never stored or logged.
        const rejected = this.session?.addLevels(msg) ?? null;
        if (rejected) this.sendError(errorInfo('INVALID_MESSAGE', levelsRejectionMessage(rejected)), false);
        return;
      }

      case 'meeting.participants':
      case 'meeting.speaking': {
        // A hint like audio.levels (§16.5): ignored without a session; names are never logged.
        const budget = this.meetingBudget.take();
        if (budget !== 'ok') {
          if (budget === 'first_drop') this.sendError(errorInfo('RATE_LIMITED', 'Too many meeting messages; some were dropped.', true), false);
          return;
        }
        if (msg.type === 'meeting.participants') this.session?.onMeetingParticipants(msg);
        else this.session?.onMeetingSpeaking(msg);
        return;
      }

      case 'moment.mark': {
        if (!this.session) {
          this.sendError(errorInfo('INVALID_STATE', 'No session is running on this connection.'), false);
          return;
        }
        // The answer is the `moment.added` the session sends itself (also for a repeated clientId).
        const result = this.session.markBookmark({ clientId: msg.clientId, ...(msg.atMs !== undefined ? { atMs: msg.atMs } : {}), note: msg.note ?? null });
        if (!result.ok) this.sendError(errorInfo(result.code, result.message, result.code === 'RATE_LIMITED' && result.retryable), false);
        return;
      }

      case 'translation.retry': {
        if (!this.session) {
          this.sendError(errorInfo('INVALID_STATE', 'No session is running on this connection.'), false);
          return;
        }
        const result = this.session.retryTranslation(msg.segmentId, msg.language);
        if (!result.ok) this.sendError(result.error, false);
        return;
      }

      case 'session.end':
        if (!this.session) {
          this.sendError(errorInfo('INVALID_STATE', 'No session is running on this connection.'), false);
          return;
        }
        // Idempotent; resolves after session.ended was sent. The final notes follow in the background.
        await this.session.end('user');
        return;
    }
  }

  /** §14.5: extension origins need a token; AUTH_REQUIRED needs some user. Sends a fatal error otherwise. */
  private authenticatedEnough(): boolean {
    if (this.auth.tokenRequired && !this.tokenAuthed) {
      this.sendError(errorInfo('UNAUTHENTICATED', 'Send auth {token} before starting a session.'), true);
      return false;
    }
    if (this.app.config.authRequired && !this.auth.user) {
      this.sendError(errorInfo('UNAUTHENTICATED', 'Log in to start a session.'), true);
      return false;
    }
    return true;
  }

  private onAudio(data: RawData): void {
    const session = this.session;
    if (!session) {
      this.sendError(errorInfo('INVALID_STATE', 'Audio received before the session started.'), false);
      return;
    }
    const buf = rawToBuffer(data);
    if (buf.length === 0 || buf.length % 2 !== 0 || buf.length > MAX_AUDIO_FRAME_BYTES) {
      this.sendError(
        errorInfo('INVALID_AUDIO_FORMAT', `Audio frames must be non-empty, even-sized and at most ${MAX_AUDIO_FRAME_BYTES} bytes.`),
        false,
      );
      return;
    }
    session.writeAudio(new Uint8Array(buf.buffer, buf.byteOffset, buf.length));
  }

  private sendError(error: ErrorInfo, fatal: boolean): void {
    this.app.metrics.error(error.code);
    this.send({ type: 'error', error, fatal });
    if (fatal) this.closeSocket(closeCodeFor(error.code), error.code);
  }

  private onClose(): void {
    this.stopHeartbeat();
    this.session?.detach(this);
    this.onGone();
  }
}

function rawToBuffer(data: RawData): Buffer {
  if (Buffer.isBuffer(data)) return data;
  if (Array.isArray(data)) return Buffer.concat(data);
  return Buffer.from(data);
}

function rawToString(data: RawData): string {
  return rawToBuffer(data).toString('utf8');
}
