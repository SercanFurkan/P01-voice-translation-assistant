import type {
  MockFaults,
  SttCloseEvent,
  SttFinalEvent,
  SttPartialEvent,
  SttProvider,
  SttStream,
  SttStreamHandlers,
  SttStreamOptions,
} from '@p01/shared';
import { SpeechError, toErrorInfo } from '../../errors';
import { scriptSentence, scriptSpeaker } from './script';

/** One partial update per this much received audio. */
export const MOCK_PARTIAL_INTERVAL_MS = 300;
/** One final segment per this much received audio. */
export const MOCK_SEGMENT_MS = 3000;
const STEPS_PER_SEGMENT = MOCK_SEGMENT_MS / MOCK_PARTIAL_INTERVAL_MS; // 10
const BYTES_PER_MS = 32; // 16 kHz * 2 bytes / 1000

export interface MockSttOptions {
  faults?: MockFaults;
}

/**
 * Deterministic offline STT. Ignores the audio content: it only measures how much audio was
 * written (byte count / 32 = ms) and "recognizes" a scripted TR/EN sentence per 3 s of audio,
 * with a word-by-word partial every 300 ms. Events are delivered asynchronously (microtask),
 * like a real network provider, and always in order: partial* -> final -> partial* -> ...
 *
 * Reconnects (UB-01): the script position is kept per `clientReferenceId` (the session id), so a stream
 * opened after a drop continues with the next unfinalized sentence instead of restarting the script.
 * That matches what the backend does: it replays only audio after the last final, so the new stream's
 * first sentence is the one that was open when the old stream dropped. Without a `clientReferenceId`
 * every stream starts at sentence 0.
 *
 * Speakers (only when `options.diarization` is true): the true speaker alternates every 2 script sentences
 * (A, A, B, B, A, ...). Labels are per stream, in order of first appearance ("1" for the first speaker heard in
 * that stream), like Soniox restarting its numbering on a new connection. `sttSpeakerFlipEvery: N` makes every Nth
 * sentence of a stream show the other speaker's label in the first half of its partials; its final is always true.
 * Without diarization no event carries a `speaker`.
 *
 * Faults: `sttOpenError` makes every openStream reject; `sttDropAfterMs` closes the FIRST stream
 * opened by this provider instance with STT_STREAM_DROPPED once it has received that much audio
 * (later streams are healthy so reconnect logic can be tested).
 */
export class MockSttProvider implements SttProvider {
  readonly name = 'mock';
  private readonly faults: MockFaults;
  private dropArmed: boolean;
  /** Next script sentence per session (clientReferenceId); bounded, oldest evicted first. */
  private readonly cursors = new Map<string, number>();

  constructor(options: MockSttOptions = {}) {
    this.faults = options.faults ?? {};
    this.dropArmed = this.faults.sttDropAfterMs !== undefined;
  }

  async openStream(options: SttStreamOptions, handlers: SttStreamHandlers): Promise<SttStream> {
    if (this.faults.sttOpenError) {
      throw new SpeechError(this.faults.sttOpenError, `Mock STT open failed (${this.faults.sttOpenError})`);
    }
    let dropAfterMs: number | undefined;
    if (this.dropArmed) {
      this.dropArmed = false;
      dropAfterMs = this.faults.sttDropAfterMs;
    }
    const key = options.clientReferenceId;
    const cursor: ScriptCursor =
      key === undefined
        ? { next: 0, advance() {} }
        : {
            next: this.cursors.get(key) ?? 0,
            advance: (index) => this.setCursor(key, index + 1),
          };
    return new MockSttStream(handlers, dropAfterMs, cursor, options.diarization === true, this.faults.sttSpeakerFlipEvery);
  }

  private setCursor(key: string, next: number): void {
    this.cursors.delete(key);
    this.cursors.set(key, next);
    if (this.cursors.size > MAX_TRACKED_SESSIONS) {
      const oldest = this.cursors.keys().next().value;
      if (oldest !== undefined) this.cursors.delete(oldest);
    }
  }
}

const MAX_TRACKED_SESSIONS = 200;

/** Script position shared by the successive streams of one session. */
interface ScriptCursor {
  /** Index of the first script sentence of the stream. */
  next: number;
  /** Called when the final of script sentence `index` is delivered. */
  advance(index: number): void;
}

class MockSttStream implements SttStream {
  private audioMs = 0;
  private sentenceIndex: number;
  /** Stream time at which the current sentence started. */
  private sentenceStartMs = 0;
  /** Number of partial steps already emitted for the current sentence (0..9). */
  private emittedSteps = 0;
  private closed = false;
  private readonly queue: Array<() => void> = [];
  private flushScheduled = false;
  private closeResolvers: Array<() => void> = [];
  /** Per-stream raw labels by true speaker, in order of first appearance. */
  private readonly labels = new Map<'A' | 'B', string>();

  constructor(
    private readonly handlers: SttStreamHandlers,
    private readonly dropAfterMs: number | undefined,
    private readonly cursor: ScriptCursor,
    private readonly diarization: boolean,
    private readonly speakerFlipEvery: number | undefined,
  ) {
    this.sentenceIndex = cursor.next;
  }

  write(pcm: Uint8Array): void {
    if (this.closed || pcm.length === 0) return;
    this.audioMs += pcm.length / BYTES_PER_MS;
    this.advance();
    if (this.dropAfterMs !== undefined && this.audioMs >= this.dropAfterMs) {
      this.close({
        reason: 'error',
        error: toErrorInfo(
          new SpeechError('STT_STREAM_DROPPED', 'Mock STT stream dropped (injected fault)', { retryable: true }),
        ),
      });
    }
  }

  finalize(): void {
    if (this.closed) return;
    this.finalizeOpenSentence();
  }

  async end(): Promise<void> {
    if (this.closed) return this.whenClosed();
    this.finalizeOpenSentence();
    this.close({ reason: 'completed' });
    return this.whenClosed();
  }

  abort(): void {
    if (this.closed) return;
    this.close({ reason: 'completed' }, true);
  }

  /** Emit every step boundary crossed by the audio received so far. */
  private advance(): void {
    for (;;) {
      const elapsed = this.audioMs - this.sentenceStartMs;
      const steps = Math.floor(elapsed / MOCK_PARTIAL_INTERVAL_MS);
      if (steps >= STEPS_PER_SEGMENT) {
        // Emit remaining partial steps below 10 (a single big write), then the final.
        this.emitPartialUpTo(STEPS_PER_SEGMENT - 1);
        const endMs = this.sentenceStartMs + MOCK_SEGMENT_MS;
        this.emitFinal(this.words(), endMs);
        this.sentenceIndex++;
        this.sentenceStartMs = endMs;
        this.emittedSteps = 0;
        continue;
      }
      this.emitPartialUpTo(steps);
      return;
    }
  }

  private words(): string[] {
    return scriptSentence(this.sentenceIndex).text.split(' ');
  }

  private emitPartialUpTo(steps: number): void {
    const words = this.words();
    while (this.emittedSteps < steps) {
      this.emittedSteps++;
      const count = Math.max(1, Math.round((words.length * this.emittedSteps) / STEPS_PER_SEGMENT));
      const event: SttPartialEvent = {
        text: words.slice(0, count).join(' '),
        language: scriptSentence(this.sentenceIndex).language,
        startMs: this.sentenceStartMs,
        ...this.speakerField(this.isFlipped(this.emittedSteps)),
      };
      this.enqueue(() => this.handlers.onPartial(event));
    }
  }

  private emitFinal(words: string[], endMs: number): void {
    const event: SttFinalEvent = {
      text: words.join(' '),
      language: scriptSentence(this.sentenceIndex).language,
      startMs: this.sentenceStartMs,
      endMs,
      confidence: 0.95,
      ...this.speakerField(false),
    };
    const index = this.sentenceIndex;
    this.enqueue(() => {
      this.handlers.onFinal(event);
      this.cursor.advance(index);
    });
  }

  /** True while a flipped sentence is still in the first half of its partials. */
  private isFlipped(step: number): boolean {
    const every = this.speakerFlipEvery;
    if (!this.diarization || every === undefined || every <= 0) return false;
    const sentenceInStream = this.sentenceIndex - this.cursor.next + 1;
    return sentenceInStream % every === 0 && step <= STEPS_PER_SEGMENT / 2;
  }

  /**
   * `{ speaker }` for the current sentence, or `{}` without diarization. A true label is committed on first
   * use; a flipped label for a speaker not heard yet is the next free number, committed only by a true use.
   */
  private speakerField(flipped: boolean): { speaker?: string } {
    if (!this.diarization) return {};
    const truth = scriptSpeaker(this.sentenceIndex);
    const shown = flipped ? (truth === 'A' ? 'B' : 'A') : truth;
    const known = this.labels.get(shown);
    if (known !== undefined) return { speaker: known };
    if (!flipped) {
      const next = String(this.labels.size + 1);
      this.labels.set(shown, next);
      return { speaker: next };
    }
    // The true speaker takes the next free number if it has none yet; the phantom label is the one after.
    return { speaker: String(this.labels.size + (this.labels.has(truth) ? 1 : 2)) };
  }

  /** Force-final whatever is open (words shown in the last partial). */
  private finalizeOpenSentence(): void {
    if (this.emittedSteps === 0) return;
    const words = this.words();
    const count = Math.max(1, Math.round((words.length * this.emittedSteps) / STEPS_PER_SEGMENT));
    this.emitFinal(words.slice(0, count), Math.max(this.audioMs, this.sentenceStartMs));
    this.sentenceIndex++;
    this.sentenceStartMs = this.audioMs;
    this.emittedSteps = 0;
  }

  private enqueue(task: () => void): void {
    this.queue.push(task);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.flushScheduled) return;
    this.flushScheduled = true;
    queueMicrotask(() => {
      this.flushScheduled = false;
      this.flush();
    });
  }

  private flush(): void {
    while (this.queue.length > 0) {
      const task = this.queue.shift();
      task?.();
    }
  }

  /** Close once: pending events are delivered first (unless discard), then onClose. */
  private close(event: SttCloseEvent, discardPending = false): void {
    if (this.closed) return;
    this.closed = true;
    if (discardPending) this.queue.length = 0;
    this.enqueue(() => {
      this.handlers.onClose(event);
      const resolvers = this.closeResolvers;
      this.closeResolvers = [];
      for (const resolve of resolvers) resolve();
    });
  }

  private whenClosed(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.closeResolvers.push(resolve);
      // If onClose already ran, the queue is empty and nothing would resolve us.
      if (this.queue.length === 0 && !this.flushScheduled) resolve();
    });
  }
}
