import { describe, expect, it } from 'vitest';
import { SpeechError, isProviderError, isRetryableCode, toErrorInfo } from '../src/errors';

describe('SpeechError', () => {
  it('carries code, retryable default and optional retryAfterMs', () => {
    const e = new SpeechError('STT_RATE_LIMITED', 'slow down', { retryAfterMs: 1500 });
    expect(e).toBeInstanceOf(Error);
    expect(e.code).toBe('STT_RATE_LIMITED');
    expect(e.retryable).toBe(true);
    expect(e.retryAfterMs).toBe(1500);
    expect(e.name).toBe('SpeechError');
  });

  it('non-retryable codes default to retryable=false and can be overridden', () => {
    expect(new SpeechError('STT_AUTH_FAILED', 'x').retryable).toBe(false);
    expect(new SpeechError('LLM_AUTH_FAILED', 'x').retryable).toBe(false);
    expect(new SpeechError('TRANSLATION_REFUSED', 'x').retryable).toBe(false);
    expect(new SpeechError('TRANSLATION_FAILED', 'x', { retryable: false }).retryable).toBe(false);
  });

  it('keeps the cause but toInfo() drops it', () => {
    const cause = new Error('inner');
    const e = new SpeechError('SUMMARY_FAILED', 'boom', { cause });
    expect(e.cause).toBe(cause);
    expect(e.toInfo()).toEqual({ code: 'SUMMARY_FAILED', message: 'boom', retryable: true });
  });

  it('isRetryableCode matches the documented set', () => {
    expect(isRetryableCode('STT_UNAVAILABLE')).toBe(true);
    expect(isRetryableCode('STT_QUOTA_EXCEEDED')).toBe(false);
    expect(isRetryableCode('TRANSCRIPT_EMPTY')).toBe(false);
  });
});

describe('isProviderError', () => {
  it('accepts SpeechError', () => {
    expect(isProviderError(new SpeechError('INTERNAL_ERROR', 'x'))).toBe(true);
  });
  it('accepts a plain Error decorated with a valid code + retryable', () => {
    const e = Object.assign(new Error('x'), { code: 'STT_UNAVAILABLE', retryable: true });
    expect(isProviderError(e)).toBe(true);
  });
  it('rejects unknown codes, non-errors and missing retryable', () => {
    expect(isProviderError(Object.assign(new Error('x'), { code: 'NOPE', retryable: true }))).toBe(false);
    expect(isProviderError(Object.assign(new Error('x'), { code: 'STT_UNAVAILABLE' }))).toBe(false);
    expect(isProviderError({ code: 'STT_UNAVAILABLE', message: 'x', retryable: true })).toBe(false);
    expect(isProviderError(null)).toBe(false);
    expect(isProviderError('x')).toBe(false);
  });
});

describe('toErrorInfo', () => {
  it('omits retryAfterMs when absent', () => {
    const info = toErrorInfo(new SpeechError('STT_UNAVAILABLE', 'x'));
    expect(Object.keys(info).sort()).toEqual(['code', 'message', 'retryable']);
  });
});
