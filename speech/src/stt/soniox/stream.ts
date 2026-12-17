import type WebSocket from 'ws';
import type { ErrorInfo, SttCloseEvent, SttStream, SttStreamHandlers } from '@p01/shared';
import { SpeechError, toErrorInfo } from '../../errors';
import { TokenAssembler } from './assembler';
import type { AssemblerEvent, AssemblerOptions } from './assembler';
import { mapSonioxErrorResponse, sanitizeMessage } from './errors';
import { FINALIZE_MESSAGE, KEEPALIVE_MESSAGE, isErrorResponse, parseSonioxResponse } from './messages';
import type { SonioxResponse } from './messages';

export interface SonioxStreamOptions {
  /** Send a keepalive when nothing was sent for this long (Soniox limit: 20 s during a session). */
  keepaliveIdleMs: number;
  /** How often idleness is checked. */
  keepaliveCheckMs: number;
  /** end(): give up waiting for `finished` after this long and close with what we have. */
  endTimeoutMs: number;
  /** Secrets to scrub from any upstream text that ends up in error messages. */
  secrets: readonly string[];
  /** Debug tap for every parsed server message (eval only). Exceptions are swallowed. */
  onRawResponse?: (response: SonioxResponse) => void;
  /** Assembler settings (e.g. `turnGapMs` from STT_TURN_GAP_MS). Defaults when absent. */
  assembler?: AssemblerOptions;
}

/**
 * One upstream Soniox connection, already open and configured. Never reconnects.
 * `onClose` is called exactly once (unless the stream failed while still opening: then the
 * `whenReady()` promise rejects instead and no handler is called).
 */
export class SonioxStream implements SttStream {
  private readonly assembler: TokenAssembler;
  private closed = false;
  private ending = false;
  private lastSendAt = Date.now();
  private keepaliveTimer: ReturnType<typeof setInterval> | undefined;
  private endTimer: ReturnType<typeof setTimeout> | undefined;
  private opening: { resolve: () => void; reject: (e: SpeechError) => void; timer: ReturnType<typeof setTimeout> | undefined } | null = null;
  private resolveClosed!: () => void;
  private readonly closedPromise = new Promise<void>((resolve) => {
    this.resolveClosed = resolve;
  });

  constructor(
    private readonly ws: WebSocket,
    private readonly handlers: SttStreamHandlers,
    private readonly options: SonioxStreamOptions,
  ) {
    this.assembler = new TokenAssembler(options.assembler);
    ws.on('message', (data, isBinary) => this.onMessage(data, isBinary));
    ws.on('error', (err) => this.fail(errorInfoFromSocket(err, options.secrets)));
    ws.on('close', (code) => this.onSocketClose(code));
  }

  /**
   * Resolves once the connection survived `settleMs` after the config message was sent.
   * Soniox reports bad keys / bad config with an error JSON right after the start message, so
   * waiting briefly lets `openStream` reject with the real reason instead of failing mid-session.
   */
  whenReady(settleMs: number): Promise<void> {
    if (this.closed) return Promise.reject(new SpeechError('STT_UNAVAILABLE', 'Speech connection closed while opening'));
    if (settleMs <= 0) {
      this.startKeepalive();
      return Promise.resolve();
    }
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.opening = null;
        this.startKeepalive();
        resolve();
      }, settleMs);
      this.opening = { resolve, reject, timer };
    });
  }

  write(pcm: Uint8Array): void {
    if (this.closed || this.ending || pcm.length === 0) return;
    this.send(pcm, true);
  }

  finalize(): void {
    if (this.closed || this.ending) return;
    this.send(FINALIZE_MESSAGE, false);
  }

  end(): Promise<void> {
    if (this.closed || this.ending) return this.closedPromise;
    this.ending = true;
    this.stopKeepalive();
    // An empty TEXT frame ends the stream; the server answers with the remaining tokens + finished:true.
    this.send('', false);
    this.endTimer = setTimeout(() => {
      this.dispatch(this.assembler.flush(true));
      this.close({ reason: 'completed' });
    }, this.options.endTimeoutMs);
    return this.closedPromise;
  }

  abort(): void {
    if (this.closed) return;
    this.close({ reason: 'completed' });
  }

  /* ------------------------------ internals ------------------------------ */

  private send(data: Uint8Array | string, binary: boolean): void {
    if (this.ws.readyState !== this.ws.OPEN) return;
    this.lastSendAt = Date.now();
    this.ws.send(data, { binary }, (err) => {
      if (err) this.fail(errorInfoFromSocket(err, this.options.secrets));
    });
  }

  private startKeepalive(): void {
    if (this.keepaliveTimer || this.closed) return;
    this.keepaliveTimer = setInterval(() => {
      if (this.closed || this.ending) return;
      if (Date.now() - this.lastSendAt >= this.options.keepaliveIdleMs) this.send(KEEPALIVE_MESSAGE, false);
    }, this.options.keepaliveCheckMs);
    this.keepaliveTimer.unref?.();
  }

  private stopKeepalive(): void {
    if (this.keepaliveTimer) clearInterval(this.keepaliveTimer);
    this.keepaliveTimer = undefined;
  }

  private onMessage(data: WebSocket.RawData, isBinary: boolean): void {
    if (this.closed || isBinary) return;
    const response = parseSonioxResponse(rawToString(data));
    if (!response) return; // not JSON: ignore
    if (this.options.onRawResponse) {
      try {
        this.options.onRawResponse(response);
      } catch {
        // a debug tap must never break the stream
      }
    }

    if (isErrorResponse(response)) {
      this.fail(mapSonioxErrorResponse(response, this.options.secrets));
      return;
    }
    if (response.tokens && response.tokens.length > 0) {
      this.dispatch(this.assembler.push(response.tokens));
    } else if (response.tokens) {
      // Empty token list still lets the assembler drop a vanished partial.
      this.dispatch(this.assembler.push([]));
    }
    if (response.finished === true) {
      if (this.ending) {
        this.dispatch(this.assembler.flush(true));
        this.close({ reason: 'completed' });
      } else {
        this.fail({
          code: 'STT_STREAM_DROPPED',
          retryable: true,
          message: 'Speech service ended the stream unexpectedly',
        });
      }
    }
  }

  private onSocketClose(code: number): void {
    if (this.closed) return;
    if (this.ending) {
      // Closed during a graceful end without `finished`: deliver what we have.
      this.dispatch(this.assembler.flush(true));
      this.close({ reason: 'completed' });
      return;
    }
    this.fail({
      code: 'STT_STREAM_DROPPED',
      retryable: true,
      message: `Speech connection closed unexpectedly (WebSocket code ${code})`,
    });
  }

  private dispatch(events: AssemblerEvent[]): void {
    for (const e of events) {
      if (this.closed) return;
      try {
        if (e.type === 'partial') this.handlers.onPartial(e.event);
        else this.handlers.onFinal(e.event);
      } catch {
        // A throwing handler must not break the socket loop.
      }
    }
  }

  private fail(error: ErrorInfo): void {
    this.close({ reason: 'error', error: toErrorInfo(error) });
  }

  private close(event: SttCloseEvent): void {
    if (this.closed) return;
    this.closed = true;
    this.stopKeepalive();
    if (this.endTimer) clearTimeout(this.endTimer);
    const opening = this.opening;
    this.opening = null;
    try {
      this.ws.terminate();
    } catch {
      // already gone
    }
    if (opening) {
      if (opening.timer) clearTimeout(opening.timer);
      const info = event.error ?? { code: 'STT_UNAVAILABLE', retryable: true, message: 'Speech connection closed while opening' };
      opening.reject(new SpeechError(info.code, info.message, {
        retryable: info.retryable,
        ...(info.retryAfterMs !== undefined ? { retryAfterMs: info.retryAfterMs } : {}),
      }));
      this.resolveClosed();
      return;
    }
    try {
      this.handlers.onClose(event);
    } catch {
      // ignore handler errors
    }
    this.resolveClosed();
  }
}

function rawToString(data: WebSocket.RawData): string {
  if (typeof data === 'string') return data;
  if (Array.isArray(data)) return Buffer.concat(data).toString('utf8');
  if (data instanceof ArrayBuffer) return Buffer.from(data).toString('utf8');
  return data.toString('utf8');
}

function errorInfoFromSocket(err: Error, secrets: readonly string[]): ErrorInfo {
  return {
    code: 'STT_STREAM_DROPPED',
    retryable: true,
    message: `Speech connection error: ${sanitizeMessage(err.message, secrets)}`,
  };
}
