import { SpeechError } from '../errors';

/** Rejection used by the mocks when the caller aborts. Retryable=false: an abort is deliberate. */
export function notesAbortedError(code: 'NOTES_FAILED' | 'NOTES_TRANSLATION_FAILED' = 'NOTES_FAILED'): SpeechError {
  return new SpeechError(code, 'Notes call aborted', { retryable: false });
}

/** Sleep that rejects as soon as `signal` aborts. */
export function sleepAbortable(
  ms: number,
  signal: AbortSignal | undefined,
  code: 'NOTES_FAILED' | 'NOTES_TRANSLATION_FAILED' = 'NOTES_FAILED',
): Promise<void> {
  if (signal?.aborted) return Promise.reject(notesAbortedError(code));
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(notesAbortedError(code));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
