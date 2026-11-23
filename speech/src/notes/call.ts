import { SpeechError } from '../errors';
import type { NotesCallOptions } from '@p01/shared';

/** Minimal usage shape of an Anthropic message. */
export interface UsageLike {
  input_tokens?: number;
  output_tokens?: number;
}

/** Report token usage (numbers only). A throwing callback must never break the call. */
export function reportUsage(usage: UsageLike | undefined, options: NotesCallOptions): void {
  if (!usage || !options.onUsage) return;
  try {
    options.onUsage({ inputTokens: usage.input_tokens ?? 0, outputTokens: usage.output_tokens ?? 0 });
  } catch {
    // ignore callback errors
  }
}

export interface AttemptHandle {
  /** Aborted on timeout or when the caller aborts. */
  signal: AbortSignal;
  /** Rejects with an abort marker on timeout / caller abort (race it against the SDK promise). */
  aborted: Promise<never>;
}

/**
 * Run ONE attempt with its own timeout, wired to the caller's abort signal.
 * `run` gets a signal and a promise that rejects on abort (so a hung SDK call can't outlive the timeout).
 * Non-SpeechErrors are converted with `mapError(error, timedOut)`.
 * `onAbort` lets the caller abort the underlying stream (e.g. `stream.abort()`).
 */
export async function runTimedAttempt<T>(args: {
  timeoutMs: number;
  callerSignal: AbortSignal | undefined;
  run: (handle: AttemptHandle) => Promise<T>;
  mapError: (e: unknown, timedOut: boolean) => SpeechError;
  onAbort?: () => void;
}): Promise<T> {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, args.timeoutMs);
  const onCallerAbort = (): void => controller.abort();
  args.callerSignal?.addEventListener('abort', onCallerAbort, { once: true });
  if (args.callerSignal?.aborted) controller.abort();

  let rejectOnAbort!: (e: Error) => void;
  const aborted = new Promise<never>((_, reject) => {
    rejectOnAbort = reject;
  });
  aborted.catch(() => undefined);
  const onAbort = (): void => rejectOnAbort(new Error('aborted'));
  controller.signal.addEventListener('abort', onAbort, { once: true });
  if (controller.signal.aborted) onAbort();

  try {
    return await args.run({ signal: controller.signal, aborted });
  } catch (e) {
    if (e instanceof SpeechError) throw e;
    throw args.mapError(e, timedOut);
  } finally {
    clearTimeout(timer);
    args.callerSignal?.removeEventListener('abort', onCallerAbort);
    controller.signal.removeEventListener('abort', onAbort);
    if (timedOut || args.callerSignal?.aborted) {
      try {
        args.onAbort?.();
      } catch {
        // ignore
      }
    }
  }
}

function sleep(ms: number, signal: AbortSignal | undefined, aborted: () => SpeechError): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(aborted());
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(aborted());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/**
 * Up to `maxAttempts` attempts. Retries only retryable errors that are not timeouts (a timed-out call
 * already used its whole budget), waiting `retryAfterMs` (if <= maxRetryAfterMs) or `backoffMs`.
 */
export async function withRetry<T>(args: {
  maxAttempts: number;
  signal: AbortSignal | undefined;
  backoffMs: number;
  maxRetryAfterMs: number;
  abortedError: () => SpeechError;
  attempt: () => Promise<T>;
}): Promise<T> {
  for (let n = 1; ; n++) {
    if (args.signal?.aborted) throw args.abortedError();
    try {
      return await args.attempt();
    } catch (e) {
      const error = e as SpeechError;
      const retryable = error.retryable === true && error.code !== 'NOTES_TIMEOUT';
      if (!retryable || n >= args.maxAttempts || args.signal?.aborted) throw error;
      const wait = error.retryAfterMs ?? args.backoffMs;
      if (wait > args.maxRetryAfterMs) throw error;
      await sleep(wait, args.signal, args.abortedError);
    }
  }
}

/** Concatenate the text blocks of a message. */
export function messageText(content: ReadonlyArray<{ type: string; text?: string }>): string {
  return content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('');
}
