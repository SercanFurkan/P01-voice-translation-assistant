import type {
  ErrorInfo,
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
/** Gaps shorter than this (ms) between the resume point and the oldest buffered audio are not worth a warning. */
const GAP_WARN_MS = 100;

export interface SupervisorEvents {
  /** Events carry SESSION-timeline timestamps (stream offset already applied). */
  onPartial(event: SttPartialEvent): void;
  onFinal(event: SttFinalEvent): void;
  onStatus(status: SttConnectionStatus): void;
  /** Non-fatal problems to show the user (STT_UNAVAILABLE, AUDIO_BUFFER_OVERFLOW, auth/quota errors...). */
  onWarning(error: ErrorInfo): void;
}

export interface SupervisorOptions {
  provider: SttProvider;
  streamOptions: SttStreamOptions;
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
  /** Session-timeline ms of stream time 0. */
  offsetMs: number;
  accepting: boolean;
  closed: boolean;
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
  private opening = false;
  private _status: SttConnectionStatus = 'connecting';
  /** Session ms from which audio must be replayed into the next stream. */
  private resumePointMs = 0;
  private lastFinalEndMs = 0;
  private attempt = 0;
  private retryTimer: NodeJS.Timeout | undefined;
  private downTimer: NodeJS.Timeout | undefined;
  private rotateTimer: NodeJS.Timeout | undefined;
  private downReported = false;
  private gaveUp = false;

  constructor(private readonly opts: SupervisorOptions) {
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
    this.setStatus('connected');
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
    await this.detachCurrent(true);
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
    if (this.mode === 'stopped') return;
    this.mode = 'stopped';
    this.clearTimers();
    await this.detachCurrent(true, timeoutMs);
  }

  abort(): void {
    this.mode = 'stopped';
    this.clearTimers();
    const w = this.current;
    this.current = null;
    if (w) {
      w.accepting = false;
      w.stream.abort();
    }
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
   * Stop forwarding audio to the current stream and close it. `flush` ends it gracefully so the last finals are
   * delivered (events keep flowing until it is closed); otherwise it is aborted. The resume point becomes the
   * position where forwarding stopped when the flush completed, or the last final when it had to be aborted.
   */
  private async detachCurrent(flush: boolean, timeoutMs = 3000): Promise<void> {
    const w = this.current;
    this.current = null;
    const cutMs = this.totalMs;
    if (!w) return;
    let flushed = false;
    if (flush) {
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<'timeout'>((resolve) => {
        timer = setTimeout(() => resolve('timeout'), timeoutMs);
      });
      try {
        flushed = (await Promise.race([w.stream.end().then(() => 'done' as const), timeout])) === 'done';
      } catch {
        flushed = false;
      } finally {
        clearTimeout(timer);
      }
    }
    if (!flushed) w.stream.abort();
    w.accepting = false;
    this.resumePointMs = flushed ? cutMs : this.lastFinalEndMs;
  }

  /** Open a stream positioned at the resume point and replay buffered audio into it. Throws if the open fails. */
  private async openStream(): Promise<void> {
    if (this.opening) return;
    this.opening = true;
    try {
      const oldest = this.ring.startMs;
      const replayFrom = Math.max(this.resumePointMs, oldest);
      const gapMs = replayFrom - this.resumePointMs;
      const wrapper: Wrapper = { stream: undefined as unknown as SttStream, offsetMs: replayFrom, accepting: true, closed: false };
      const ev = this.opts.events;
      const stream = await this.opts.provider.openStream(this.opts.streamOptions, {
        onPartial: (e) => {
          if (wrapper.accepting) ev.onPartial({ ...e, startMs: e.startMs + wrapper.offsetMs });
        },
        onFinal: (e) => {
          if (!wrapper.accepting) return;
          const final = { ...e, startMs: e.startMs + wrapper.offsetMs, endMs: e.endMs + wrapper.offsetMs };
          this.lastFinalEndMs = Math.max(this.lastFinalEndMs, final.endMs);
          ev.onFinal(final);
        },
        onClose: (e) => {
          wrapper.closed = true;
          if (this.current !== wrapper) return; // closed by us (pause/end/rotate) or superseded
          this.current = null;
          wrapper.accepting = false;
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
      if (gapMs > GAP_WARN_MS) {
        this.opts.events.onWarning(errorInfo('AUDIO_BUFFER_OVERFLOW', 'Some audio was skipped while the speech service was unavailable.'));
      }
      this.current = wrapper;
      for (const chunk of this.ring.sliceFrom(replayFrom)) stream.write(chunk);
      this.armRotation();
    } finally {
      this.opening = false;
    }
  }

  private handleDrop(error: ErrorInfo): void {
    if (this.mode !== 'running') return;
    this.opts.log.warn('stt stream dropped', { code: error.code, retryable: error.retryable });
    clearTimeout(this.rotateTimer);
    // The open partial belongs to audio that will be replayed (or lost): clear it.
    this.opts.events.onPartial({ text: '', language: null, startMs: 0 });
    this.resumePointMs = this.lastFinalEndMs;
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
    if (this.mode !== 'running' || this.current) return;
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
    await this.detachCurrent(true);
    if (this.mode !== 'running') return;
    this.attempt = 0;
    this.schedule(0);
  }
}
