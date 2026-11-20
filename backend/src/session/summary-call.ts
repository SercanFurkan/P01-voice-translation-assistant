import type { ErrorInfo, MeetingSummary, Summarizer } from '@p01/shared';
import { errorInfo, toErrorInfo } from '../errors';
import type { SessionView } from './view';

export type SummaryOutcome = { ok: true; summary: MeetingSummary } | { ok: false; error: ErrorInfo };

/**
 * Run the summarizer for a session view with a hard timeout and an external cancel signal.
 * Never throws. Empty meetings fail with TRANSCRIPT_EMPTY without calling the model.
 * The summarizer owns its own retries; the timeout here is the backend's final safety net.
 */
export async function generateSummary(
  summarizer: Summarizer,
  view: Pick<SessionView, 'sessionId' | 'config' | 'segments' | 'startedAt'> & { endedAt: string },
  timeoutMs: number,
  cancel?: AbortSignal,
): Promise<SummaryOutcome> {
  if (view.segments.length === 0) {
    return { ok: false, error: errorInfo('TRANSCRIPT_EMPTY', 'Nothing was transcribed, so there is nothing to summarize.') };
  }
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  const onCancel = (): void => controller.abort();
  if (cancel?.aborted) controller.abort();
  cancel?.addEventListener('abort', onCancel, { once: true });

  const aborted = new Promise<never>((_, reject) => {
    const fire = (): void => reject(Object.assign(new Error('aborted'), { name: 'AbortError' }));
    if (controller.signal.aborted) fire();
    else controller.signal.addEventListener('abort', fire, { once: true });
  });
  aborted.catch(() => {}); // avoid an unhandled rejection when the summarizer wins the race

  try {
    const summary = await Promise.race([
      summarizer.summarize(
        {
          sessionId: view.sessionId,
          language: view.config.summaryLanguage,
          config: view.config,
          segments: view.segments,
          startedAt: view.startedAt,
          endedAt: view.endedAt,
        },
        { signal: controller.signal },
      ),
      aborted,
    ]);
    return { ok: true, summary };
  } catch (err) {
    if (timedOut) return { ok: false, error: errorInfo('SUMMARY_TIMEOUT', 'Summary generation timed out.', true) };
    if (cancel?.aborted) return { ok: false, error: errorInfo('SUMMARY_FAILED', 'Summary generation was cancelled.', true) };
    return { ok: false, error: toErrorInfo(err, 'SUMMARY_FAILED', 'Summary generation failed.') };
  } finally {
    clearTimeout(timer);
    cancel?.removeEventListener('abort', onCancel);
  }
}
