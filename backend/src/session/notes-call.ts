import type { ErrorCode, ErrorInfo, NotesCallOptions, NotesUsage } from '@p01/shared';
import { errorInfo, toErrorInfo } from '../errors';
import type { Logger } from '../log';

export type NotesCallKind = 'live' | 'final' | 'translation';
export type NotesOutcome<T> = { ok: true; value: T } | { ok: false; error: ErrorInfo };

export interface NotesCallEvent {
  kind: NotesCallKind;
  model: string;
  /** Tokens reported by the provider; null when it reported none (failed or cancelled calls). */
  usage: NotesUsage | null;
  /** Error code of a failed call, null on success. */
  error: ErrorCode | null;
}

/** Running totals of one session, for the cost log at the end (numbers only). */
export class NotesUsageTotals {
  liveCalls = 0;
  finalCalls = 0;
  translationCalls = 0;
  inputTokens = 0;
  outputTokens = 0;
  /** Set by the session: usage ledger and metrics see every call (also after the meeting ended). */
  observer?: (event: NotesCallEvent) => void;

  add(kind: NotesCallKind, usage: NotesUsage | null, model = '', error: ErrorCode | null = null): void {
    if (kind === 'live') this.liveCalls++;
    else if (kind === 'final') this.finalCalls++;
    else this.translationCalls++;
    if (usage) {
      this.inputTokens += usage.inputTokens;
      this.outputTokens += usage.outputTokens;
    }
    try {
      this.observer?.({ kind, model, usage, error });
    } catch {
      /* bookkeeping must never break a notes call */
    }
  }
}

export interface NotesCallSettings {
  kind: NotesCallKind;
  model: string;
  log: Logger;
  totals: NotesUsageTotals;
  /** Backend safety net (the provider owns its own, shorter, timeout). */
  timeoutMs: number;
  /** Code for the safety timeout and for unknown errors. */
  timeoutCode: ErrorCode;
  failureCode: ErrorCode;
  /** External cancel (regenerate, dispose). */
  cancel?: AbortSignal;
}

/**
 * Run one notes provider call with a hard timeout and an external cancel signal. Never throws.
 * Logs `{kind, model, ms, inputTokens, outputTokens, code?}` at info level and NEVER any note or transcript text.
 */
export async function runNotesCall<T>(
  call: (options: NotesCallOptions) => Promise<T>,
  settings: NotesCallSettings,
): Promise<NotesOutcome<T>> {
  const { kind, model, log, totals, cancel } = settings;
  const startedAt = Date.now();
  const controller = new AbortController();
  let timedOut = false;
  let usage: NotesUsage | null = null;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, settings.timeoutMs);
  const onCancel = (): void => controller.abort();
  if (cancel?.aborted) controller.abort();
  cancel?.addEventListener('abort', onCancel, { once: true });

  const aborted = new Promise<never>((_, reject) => {
    const fire = (): void => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (controller.signal.aborted) fire();
    else controller.signal.addEventListener('abort', fire, { once: true });
  });
  aborted.catch(() => {}); // no unhandled rejection when the provider wins the race

  let outcome: NotesOutcome<T>;
  try {
    const value = await Promise.race([
      call({
        signal: controller.signal,
        onUsage: (u) => {
          usage = u;
        },
      }),
      aborted,
    ]);
    outcome = { ok: true, value };
  } catch (err) {
    if (timedOut) outcome = { ok: false, error: errorInfo(settings.timeoutCode, 'The notes call timed out.', true) };
    else if (cancel?.aborted) outcome = { ok: false, error: errorInfo(settings.failureCode, 'The notes call was cancelled.', true) };
    else outcome = { ok: false, error: toErrorInfo(err, settings.failureCode, 'The notes call failed.') };
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener('abort', onCancel);
  }

  totals.add(kind, usage, model, outcome.ok ? null : outcome.error.code);
  const u = usage as NotesUsage | null;
  log.info('notes call', {
    kind,
    model,
    ms: Date.now() - startedAt,
    inputTokens: u?.inputTokens ?? 0,
    outputTokens: u?.outputTokens ?? 0,
    ...(outcome.ok ? {} : { code: outcome.error.code }),
  });
  return outcome;
}
