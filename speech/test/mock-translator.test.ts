import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TranslationRequest } from '@p01/shared';
import { MockTranslator } from '../src/translate/mock-translator';
import { isProviderError } from '../src/errors';

const REQ: TranslationRequest = {
  segmentId: 'seg-000001',
  text: 'Merhaba herkese günaydın',
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  context: [],
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('MockTranslator', () => {
  it('returns "[<tgt>] <text>" after the default 50 ms delay', async () => {
    const t = new MockTranslator();
    let done = false;
    const p = t.translate(REQ).then((r) => ((done = true), r));
    await vi.advanceTimersByTimeAsync(49);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const res = await p;
    expect(res).toMatchObject({
      segmentId: 'seg-000001',
      text: '[en] Merhaba herkese günaydın',
      targetLanguage: 'en',
      model: 'mock-translator',
      latencyMs: 50,
    });
  });

  it('is deterministic for equal inputs', async () => {
    const t = new MockTranslator();
    const a = t.translate(REQ);
    const b = t.translate(REQ);
    await vi.advanceTimersByTimeAsync(100);
    expect((await a).text).toBe((await b).text);
  });

  it('streams a partial (first half of the words) then the full text', async () => {
    const t = new MockTranslator();
    const partials: string[] = [];
    const p = t.translate(REQ, { onPartial: (s) => partials.push(s) });
    await vi.advanceTimersByTimeAsync(100);
    const res = await p;
    expect(partials).toEqual(['[en] Merhaba', '[en] Merhaba herkese günaydın']);
    expect(res.text).toBe(partials[partials.length - 1]);
  });

  it('honours translateDelayMs fault', async () => {
    const t = new MockTranslator({ faults: { translateDelayMs: 500 } });
    let done = false;
    const p = t.translate(REQ).then(() => (done = true));
    await vi.advanceTimersByTimeAsync(499);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await p;
    expect(done).toBe(true);
  });

  it('translateFailEvery: every Nth call rejects with retryable TRANSLATION_FAILED', async () => {
    const t = new MockTranslator({ faults: { translateFailEvery: 3 }, delayMs: 0 });
    const results = await Promise.allSettled([1, 2, 3, 4, 5, 6].map(() => t.translate(REQ)));
    expect(results.map((r) => r.status)).toEqual([
      'fulfilled', 'fulfilled', 'rejected', 'fulfilled', 'fulfilled', 'rejected',
    ]);
    const err = (results[2] as PromiseRejectedResult).reason;
    expect(isProviderError(err)).toBe(true);
    expect(err).toMatchObject({ code: 'TRANSLATION_FAILED', retryable: true });
  });

  it('translateRefuseEvery: non-retryable TRANSLATION_REFUSED, wins over fail', async () => {
    const t = new MockTranslator({ faults: { translateRefuseEvery: 2, translateFailEvery: 2 }, delayMs: 0 });
    await t.translate(REQ);
    const err = await t.translate(REQ).catch((e) => e);
    expect(err).toMatchObject({ code: 'TRANSLATION_REFUSED', retryable: false });
  });

  it('rejects when the signal is already aborted or aborts mid-flight', async () => {
    const t = new MockTranslator();
    const pre = new AbortController();
    pre.abort();
    await expect(t.translate(REQ, { signal: pre.signal })).rejects.toMatchObject({ code: 'TRANSLATION_FAILED' });

    const mid = new AbortController();
    const p = t.translate(REQ, { signal: mid.signal });
    const assertion = expect(p).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', retryable: false });
    await vi.advanceTimersByTimeAsync(10);
    mid.abort();
    await assertion;
  });
});
