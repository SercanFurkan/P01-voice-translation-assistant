import type {
  ErrorInfo,
  SttCloseEvent,
  SttConnectionStatus,
  SttFinalEvent,
  SttPartialEvent,
  SttProvider,
  SttStream,
  SttStreamOptions,
} from '@p01/shared';
import { errorInfo, hasErrorInfoShape, toErrorInfo } from '../errors';
import type { Logger } from '../log';
import { AudioRingBuffer, BYTES_PER_MS } from './audio-ring-buffer';

export const DEFAULT_RECONNECT_BACKOFF_MS = [250, 1000, 2000, 4000, 8000];
export const DEFAULT_RECONNECT_STEADY_MS = 10_000;
/** Continuous outage after which the STT status becomes "down" (retries continue). */
export const DEFAULT_DOWN_AFTER_MS = 30_000;
/** Soniox streams are capped at 300 min; rotate before that. */
export const DEFAULT_ROTATE_AFTER_MS = 280 * 60_000;
export const DEFAULT_RING_MS = 10_000;
/** Allow the provider's 10 s handshake and 250 ms configuration window to finish during shutdown. */
export const STT_OPEN_SHUTDOWN_WAIT_MS = 12_000;
/** Gaps shorter than this (ms) between the resume point and the oldest buffered audio are not worth a warning. */
const GAP_WARN_MS = 100;

export interface SupervisorEvents {
  /**
   * Events carry SESSION-timeline timestamps (stream offset already applied). `streamIndex` is the per-session
   * index of the stream that produced the event (0, 1, 2, ... for every stream the supervisor opens: reconnect,
   * resume after a detach, rotation). A late final of a draining stream keeps the old index. Provider speaker
   * labels are only meaningful together with it (Soniox restarts its numbering on every stream).
   */
  onPartial(event: SttPartialEvent, streamIndex: number): void;
  onFinal(event: SttFinalEvent, streamIndex: number): void;
  onStatus(status: SttConnectionStatus): void;
  /** Non-fatal problems to show the user (STT_UNAVAILABLE, AUDIO_BUFFER_OVERFLOW, auth/quota errors...). */
  onWarning(error: ErrorInfo): void;
}

export interface SupervisorOptions {
  provider: SttProvider;
  streamOptions: SttStreamOptions;
  /**
   * Used once when the FIRST stream of the session closes with STT_BAD_REQUEST before any final arrived (the
   * provider accepted the connection but rejected the options, e.g. speaker labels). The supervisor reopens with
   * these options and calls `onFallback`.
   */
  fallback?: { streamOptions: SttStreamOptions; onFallback(error: ErrorInfo): void };
  events: SupervisorEvents;
  log: Logger;
  backoffMs?: readonly number[];
  steadyMs?: number;
  downAfterMs?: number;
  rotateAfterMs?: number;
  ringMs?: number;
}

type Mode = 'running' | 'paused' | 'stopped';

interface Wrapper {
  stream: SttStream;
  /** Per-session index of this stream (see SupervisorEvents). */
  streamIndex: number;
  /** Session-timeline ms of stream time 0. */
  offsetMs: number;
  accepting: boolean;
  closed?: SttCloseEvent;
}

/**
 * Owns the upstream STT stream of one session (ARCHITECTURE §9.2): reconnect with backoff, replay of audio
 * that was not finalized yet (no duplicated or lost finals), timeline offset bookkeeping, pause/resume for
 * detached sessions and proactive rotation of very long streams.
 */
export class SttSupervisor {
  private readonly ring: AudioRingBuffer;
  private readonly backoff: readonly number[];
  private readonly steadyMs: number;
  private readonly downAfterMs: number;
  private readonly rotateAfterMs: number;

  private mode: Mode = 'running';
  private current: Wrapper | null = null;
  private draining: { wrapper: Wrapper; done: Promise<void> } | null = null;
  private opening: Promise<void> | null = null;
  private _status: SttConnectionStatus = 'connecting';
  /** Session ms from which audio must be replayed into the next stream. */
  private resumePointMs = 0;
  private lastFinalEndMs = 0;
  private attempt = 0;
  /** Index the next accepted stream gets. */
  private nextStreamIndex = 0;
  private retryTimer: NodeJS.Timeout | undefined;
  private downTimer: NodeJS.Timeout | undefined;
  private rotateTimer: NodeJS.Timeout | undefined;
  private downReported = false;
  private gaveUp = false;
  private streamOptions: SttStreamOptions;
  private fallbackUsed = false;
  private finalSeen = false;

  constructor(private readonly opts: SupervisorOptions) {
    this.streamOptions = opts.streamOptions;
    this.ring = new AudioRingBuffer(opts.ringMs ?? DEFAULT_RING_MS);
    this.backoff = opts.backoffMs ?? DEFAULT_RECONNECT_BACKOFF_MS;
    this.steadyMs = opts.steadyMs ?? DEFAULT_RECONNECT_STEADY_MS;
    this.downAfterMs = opts.downAfterMs ?? DEFAULT_DOWN_AFTER_MS;
    this.rotateAfterMs = opts.rotateAfterMs ?? DEFAULT_ROTATE_AFTER_MS;
  }

  get status(): SttConnectionStatus {
    return this._status;
  }

  /** Milliseconds of audio received so far. */
  get totalMs(): number {
    return this.ring.endMs;
  }

  /** Session-timeline end of the last final segment. */
  get lastFinalMs(): number {
    return this.lastFinalEndMs;
  }

  /** Initial connect. Rejects (nothing retried) if the stream cannot be opened. */
  async start(): Promise<void> {
    await this.openStream();
    if (this.current) this.setStatus('connected');
  }

  /** Audio from the client. Always buffered; forwarded while a stream is connected. */
  write(pcm: Uint8Array): void {
    if (this.mode === 'stopped' || pcm.length === 0) return;
    this.ring.push(pcm);
    this.current?.stream.write(pcm);
  }

  /** The client went away: flush and close the stream (no upstream billing while detached). */
  async pause(): Promise<void> {
    if (this.mode !== 'running') return;
    this.mode = 'paused';
    this.clearTimers();
    await this.detachCurrent();
  }

  /** The client is back: reopen the stream and replay what is still buffered. */
  resume(): void {
    if (this.mode !== 'paused') return;
    this.mode = 'running';
    this.attempt = 0;
    this.gaveUp = false;
    this.downReported = false;
    this.setStatus('reconnecting');
    this.schedule(0);
  }

  /** Final flush for the end of the meeting. */
  async end(timeoutMs: number): Promise<void> {
    this.mode = 'stopped';
    this.clearTimers();
    await this.detachCurrent(timeoutMs);
  }

  /** Stop immediately and return a bounded wait for any in-flight connection. */
  abort(): Promise<void> | undefined {
    this.mode = 'stopped';
    this.clearTimers();
    const w = this.current ?? this.draining?.wrapper;
    this.current = null;
    if (w?.accepting) {
      w.accepting = false;
      w.stream.abort();
    }
    const opening = this.opening;
    if (!opening) return;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(() => {
        this.opts.log.warn('timed out waiting for speech connection shutdown');
        resolve();
      }, STT_OPEN_SHUTDOWN_WAIT_MS);
      timer.unref();
    });
    return Promise.race([opening.catch(() => {}), timeout]).finally(() => clearTimeout(timer));
  }

  /* ------------------------------------------------------------------ */

  private setStatus(status: SttConnectionStatus): void {
    if (this._status === status) return;
    this._status = status;
    this.opts.events.onStatus(status);
  }

  private clearTimers(): void {
    clearTimeout(this.retryTimer);
    clearTimeout(this.downTimer);
    clearTimeout(this.rotateTimer);
    this.retryTimer = this.downTimer = this.rotateTimer = undefined;
  }

  /**
   * Stop forwarding audio to the current stream and close it gracefully while its final events are delivered.
   * Pause, rotation and end share the same drain when they overlap. The resume point becomes the
   * position where forwarding stopped when the flush completed, or the last final when it had to be aborted.
   */
  private detachCurrent(timeoutMs = 3000): Promise<void> | undefined {
    if (this.draining) return this.draining.done;
    const w = this.current;
    if (!w) return;
    this.current = null;
    const done = this.drainStream(w, this.totalMs, timeoutMs).finally(() => {
      this.draining = null;
    });
    this.draining = { wrapper: w, done };
    return done;
  }

  private async drainStream(w: Wrapper, cutMs: number, timeoutMs: number): Promise<void> {
    let flushed = false;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<false>((resolve) => {
      timer = setTimeout(() => resolve(false), timeoutMs);
    });
    try {
      flushed = await Promise.race([w.stream.end().then(() => w.closed?.reason !== 'error'), timeout]);
    } catch {
      /* Rejected ends use the same replay point as timed-out ones. */
    } finally {
      clearTimeout(timer);
    }
    w.accepting = false;
    if (!flushed && !w.closed) w.stream.abort();
    this.resumePointMs = flushed ? cutMs : this.lastFinalEndMs;
  }

  /** Open a stream positioned at the resume point and replay buffered audio into it. Throws if the open fails. */
  private openStream(): Promise<void> {
    if (this.opening) return this.opening;
    this.opening = (async () => {
      const wrapper: Wrapper = { stream: undefined as unknown as SttStream, streamIndex: this.nextStreamIndex, offsetMs: 0, accepting: false };
      const ev = this.opts.events;
      const stream = await this.opts.provider.openStream(this.streamOptions, {
        onPartial: (e) => {
          if (wrapper.accepting) ev.onPartial({ ...e, startMs: e.startMs + wrapper.offsetMs }, wrapper.streamIndex);
        },
        onFinal: (e) => {
          if (!wrapper.accepting) return;
          const final = { ...e, startMs: e.startMs + wrapper.offsetMs, endMs: e.endMs + wrapper.offsetMs };
          this.finalSeen = true;
          this.lastFinalEndMs = Math.max(this.lastFinalEndMs, final.endMs);
          ev.onFinal(final, wrapper.streamIndex);
        },
        onClose: (e) => {
          wrapper.closed = e;
          wrapper.accepting = false;
          if (this.current !== wrapper) return; // closed by us (pause/end/rotate) or superseded
          this.current = null;
          if (e.reason === 'error') this.handleDrop(e.error ?? errorInfo('STT_STREAM_DROPPED', 'Speech stream closed.', true));
          else this.handleDrop(errorInfo('STT_STREAM_DROPPED', 'Speech stream closed unexpectedly.', true));
        },
      });
      wrapper.stream = stream;

      if (this.mode !== 'running') {
        // The session ended/paused while we were connecting.
        stream.abort();
        return;
      }
      if (wrapper.closed) {
        throw wrapper.closed.error ?? errorInfo('STT_STREAM_DROPPED', 'Speech stream closed unexpectedly.', true);
      }
      const replayFrom = Math.max(this.resumePointMs, this.ring.startMs);
      const gapMs = replayFrom - this.resumePointMs;
      if (gapMs > GAP_WARN_MS) {
        this.opts.events.onWarning(errorInfo('AUDIO_BUFFER_OVERFLOW', 'Some audio was skipped while the speech service was unavailable.'));
      }
      wrapper.offsetMs = replayFrom;
      wrapper.accepting = true;
      this.current = wrapper;
      this.nextStreamIndex++; // only streams that were accepted use up an index
      for (const chunk of this.ring.sliceFrom(replayFrom)) stream.write(chunk);
      this.armRotation();
    })().finally(() => {
      this.opening = null;
    });
    return this.opening;
  }

  private handleDrop(error: ErrorInfo): void {
    if (this.mode !== 'running') return;
    this.opts.log.warn('stt stream dropped', { code: error.code, retryable: error.retryable });
    clearTimeout(this.rotateTimer);
    // The open partial belongs to audio that will be replayed (or lost): clear it.
    this.opts.events.onPartial({ text: '', language: null, startMs: 0 }, Math.max(0, this.nextStreamIndex - 1));
    this.resumePointMs = this.lastFinalEndMs;
    const fallback = this.opts.fallback;
    if (fallback && !this.fallbackUsed && error.code === 'STT_BAD_REQUEST' && this.nextStreamIndex === 1 && !this.finalSeen) {
      // Reopen once with the plain options; the audio of the rejected stream is replayed from the ring.
      this.fallbackUsed = true;
      this.streamOptions = fallback.streamOptions;
      this.nextStreamIndex = 0;
      this.resumePointMs = 0;
      this.opts.log.warn('speech service rejected the stream options, reopening with the fallback options', { code: error.code });
      fallback.onFallback(error);
      this.setStatus('reconnecting');
      this.schedule(0);
      return;
    }
    if (!error.retryable) {
      this.giveUp(error);
      return;
    }
    this.setStatus('reconnecting');
    this.armDownTimer();
    const delay = this.nextDelay(error);
    this.attempt++;
    this.schedule(delay);
  }

  private giveUp(error: ErrorInfo): void {
    this.gaveUp = true;
    clearTimeout(this.retryTimer);
    clearTimeout(this.downTimer);
    this.setStatus('down');
    this.opts.events.onWarning(error);
  }

  private nextDelay(error?: ErrorInfo): number {
    const base = this.attempt < this.backoff.length ? this.backoff[this.attempt]! : this.steadyMs;
    return Math.max(base, error?.retryAfterMs ?? 0);
  }

  private armDownTimer(): void {
    if (this.downTimer || this.downReported) return;
    this.downTimer = setTimeout(() => {
      this.downTimer = undefined;
      if (this.mode !== 'running' || this.current || this.gaveUp) return;
      this.downReported = true;
      this.setStatus('down');
      this.opts.events.onWarning(errorInfo('STT_UNAVAILABLE', 'The speech service is unavailable. Still trying to reconnect.', true));
    }, this.downAfterMs);
  }

  private schedule(delayMs: number): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = setTimeout(() => void this.tryReconnect(), delayMs);
  }

  private async tryReconnect(): Promise<void> {
    this.retryTimer = undefined;
    if (this.draining) await this.draining.done;
    if (this.mode !== 'running' || this.current || this.opening) return;
    try {
      await this.openStream();
      if (this.mode !== 'running' || !this.current) return;
      this.attempt = 0;
      this.downReported = false;
      clearTimeout(this.downTimer);
      this.downTimer = undefined;
      this.setStatus('connected');
    } catch (err) {
      const error = hasErrorInfoShape(err) ? toErrorInfo(err) : errorInfo('STT_UNAVAILABLE', 'Could not reach the speech service.', true);
      if (this.mode !== 'running') return;
      this.opts.log.warn('stt reconnect failed', { code: error.code, attempt: this.attempt });
      if (!error.retryable) {
        this.giveUp(error);
        return;
      }
      this.armDownTimer();
      const delay = this.nextDelay(error);
      this.attempt++;
      this.schedule(delay);
    }
  }

  /** Planned reconnect before the provider's maximum stream duration. */
  private armRotation(): void {
    clearTimeout(this.rotateTimer);
    this.rotateTimer = setTimeout(() => void this.rotate(), this.rotateAfterMs);
    this.rotateTimer.unref();
  }

  private async rotate(): Promise<void> {
    this.rotateTimer = undefined;
    if (this.mode !== 'running' || !this.current) return;
    this.opts.log.info('rotating stt stream');
    await this.detachCurrent();
    if (this.mode !== 'running') return;
    this.attempt = 0;
    this.schedule(0);
  }
}
