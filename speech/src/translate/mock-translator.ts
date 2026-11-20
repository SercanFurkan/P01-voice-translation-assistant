import type {
  MockFaults,
  TranslateOptions,
  TranslationRequest,
  TranslationResult,
  Translator,
} from '@p01/shared';
import { SpeechError } from '../errors';

export interface MockTranslatorOptions {
  faults?: MockFaults;
  /** Default delay when `faults.translateDelayMs` is not set. */
  delayMs?: number;
}

export const MOCK_TRANSLATOR_MODEL = 'mock-translator';
export const DEFAULT_MOCK_TRANSLATE_DELAY_MS = 50;

/**
 * Deterministic offline translator: returns "[<target>] <text>" after a delay.
 * With `onPartial` it first streams the first half of the words (at half the delay).
 *
 * Faults (counted per translate() call, including retries by the backend):
 * `translateRefuseEvery` N -> every Nth call rejects TRANSLATION_REFUSED (non-retryable);
 * `translateFailEvery` N -> every Nth call rejects TRANSLATION_FAILED (retryable).
 * Refuse wins if both match. Failures happen after the delay.
 */
export class MockTranslator implements Translator {
  readonly model = MOCK_TRANSLATOR_MODEL;
  private readonly faults: MockFaults;
  private readonly delayMs: number;
  private calls = 0;

  constructor(options: MockTranslatorOptions = {}) {
    this.faults = options.faults ?? {};
    this.delayMs = this.faults.translateDelayMs ?? options.delayMs ?? DEFAULT_MOCK_TRANSLATE_DELAY_MS;
  }

  async translate(request: TranslationRequest, options: TranslateOptions = {}): Promise<TranslationResult> {
    const callNumber = ++this.calls;
    const startedAt = Date.now();
    const { signal, onPartial } = options;
    const text = `[${request.targetLanguage}] ${request.text}`;

    if (signal?.aborted) throw abortedError();

    if (onPartial) {
      const words = text.split(' ');
      const half = words.slice(0, Math.max(1, Math.ceil(words.length / 2))).join(' ');
      await sleep(Math.floor(this.delayMs / 2), signal);
      onPartial(half);
      await sleep(this.delayMs - Math.floor(this.delayMs / 2), signal);
    } else {
      await sleep(this.delayMs, signal);
    }

    const refuseEvery = this.faults.translateRefuseEvery;
    const failEvery = this.faults.translateFailEvery;
    if (refuseEvery && callNumber % refuseEvery === 0) {
      throw new SpeechError('TRANSLATION_REFUSED', 'Mock translation refused (injected fault)', {
        retryable: false,
      });
    }
    if (failEvery && callNumber % failEvery === 0) {
      throw new SpeechError('TRANSLATION_FAILED', 'Mock translation failed (injected fault)', {
        retryable: true,
      });
    }

    onPartial?.(text);
    return {
      segmentId: request.segmentId,
      text,
      targetLanguage: request.targetLanguage,
      model: this.model,
      latencyMs: Date.now() - startedAt,
    };
  }
}

function abortedError(): SpeechError {
  return new SpeechError('TRANSLATION_FAILED', 'Translation aborted', { retryable: false });
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortedError());
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
