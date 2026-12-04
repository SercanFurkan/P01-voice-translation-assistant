import { describe, expect, it } from 'vitest';
import { copy, languageNames } from '../src/copy/copy';
import { describeError, describeNotesError, endReasonText } from '../src/copy/messages';

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') out.push(value);
  else if (typeof value === 'function') {
    // Template helpers: probe with sample arguments.
    out.push(String((value as (...a: unknown[]) => unknown)('x', 'y')));
  } else if (Array.isArray(value)) value.forEach((v) => collectStrings(v, out));
  else if (value && typeof value === 'object') Object.values(value).forEach((v) => collectStrings(v, out));
  return out;
}

describe('copy', () => {
  it('has English text for permission errors', () => {
    const real = describeError({ code: 'AUDIO_PERMISSION_DENIED', message: 'x', retryable: true });
    expect(real.title).toBe('Microphone access was blocked');
    expect(real.title).not.toContain('—');
    expect(real.body).not.toContain('—');
  });

  it('contains no em dash and no Turkish characters in any copy string', () => {
    const strings = [...collectStrings(copy), ...collectStrings(languageNames)];
    expect(strings.length).toBeGreaterThan(50);
    for (const s of strings) {
      expect(s).toMatch(/^[^—]*$/);
      expect(s).not.toMatch(/[çğıöşüÇĞİÖŞÜ]/);
    }
  });

  it('keeps error and notes messages free of em dashes', () => {
    const codes = [
      'AUDIO_PERMISSION_DENIED', 'AUDIO_DEVICE_NOT_FOUND', 'AUDIO_CAPTURE_FAILED', 'TAB_AUDIO_NOT_SHARED',
      'TAB_AUDIO_ENDED', 'BROWSER_UNSUPPORTED', 'CONNECTION_LOST', 'SESSION_NOT_FOUND', 'SESSION_ENDED',
      'SESSION_LIMIT_REACHED', 'USAGE_LIMIT_REACHED', 'CAPACITY_REACHED', 'UNSUPPORTED_LANGUAGE', 'UNSUPPORTED_PROTOCOL_VERSION', 'STT_AUTH_FAILED',
      'STT_QUOTA_EXCEEDED', 'STT_UNAVAILABLE', 'STT_BAD_REQUEST', 'TRANSLATION_FAILED', 'LLM_AUTH_FAILED',
      'AUDIO_BUFFER_OVERFLOW', 'STORAGE_FAILED', 'INVALID_STATE', 'INTERNAL_ERROR',
    ] as const;
    for (const code of codes) {
      for (const fatal of [false, true]) {
        const n = describeError({ code, message: 'm', retryable: true }, fatal);
        expect(`${n.title} ${n.body}`).not.toMatch(/—|[çğıöşüÇĞİÖŞÜ]/);
      }
    }
    for (const code of ['TRANSCRIPT_EMPTY', 'NOTES_TIMEOUT', 'NOTES_REFUSED', 'NOTES_TRANSLATION_FAILED', 'LLM_AUTH_FAILED', undefined]) {
      const n = describeNotesError(code ? { code: code as never, message: 'm', retryable: true } : null, 'Turkish');
      expect(`${n.title} ${n.body}`).not.toMatch(/—|[çğıöşüÇĞİÖŞÜ]/);
    }
    expect(endReasonText('max_duration')).toMatch(/^[^—çğıöşü]*$/);
  });

  it('maps launch-limit errors to specific messages with the right retry behaviour', () => {
    const usage = describeError({ code: 'USAGE_LIMIT_REACHED', message: 'm', retryable: false, retryAfterMs: 1000 }, true);
    expect(usage.title).toBe('Daily meeting time used up');
    expect(usage.body).toContain('00:00 UTC');
    expect(usage.actions).not.toContain('retry');

    const cap = describeError({ code: 'CAPACITY_REACHED', message: 'm', retryable: false }, true);
    expect(cap.body).toContain('already running are not affected');
    expect(cap.actions).not.toContain('retry');

    const busy = describeError({ code: 'SESSION_LIMIT_REACHED', message: 'm', retryable: true }, true);
    expect(busy.title).toBe('Minuvo is busy right now');
    expect(busy.actions).toContain('retry');
    const perUser = describeError({ code: 'SESSION_LIMIT_REACHED', message: 'm', retryable: false }, true);
    expect(perUser.title).toBe('Active meeting limit reached');
  });
});
