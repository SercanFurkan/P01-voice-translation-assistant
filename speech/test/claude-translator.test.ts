import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import type { TranslationRequest } from '@p01/shared';
import { ClaudeTranslator } from '../src/translate/claude-translator';
import { retryAfterFromHeaders } from '../src/llm-errors';
import { buildSystemPrompt, buildUserMessage, cleanTranslation } from '../src/translate/prompt';
import { isProviderError } from '../src/errors';
import { createFakeClient } from './helpers/fake-anthropic';
import type { FakeAttempt } from './helpers/fake-anthropic';

const REQ: TranslationRequest = {
  segmentId: 'seg-000007',
  text: 'Cuma gününe kadar raporu göndereceğim.',
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  context: [
    { text: 'Ahmet sordu.', language: 'tr' },
    { text: 'Okay, noted.', language: 'en' },
  ],
};

function make(script: FakeAttempt[], options: Partial<ConstructorParameters<typeof ClaudeTranslator>[0]> = {}) {
  const { client, calls } = createFakeClient(script);
  const translator = new ClaudeTranslator({ client, retryBackoffMs: 5, timeoutMs: 200, secrets: ['sk-secret-key'], ...options });
  return { translator, calls };
}

const hdr = (h: Record<string, string>) => new Headers(h);
const apiErr = <T extends new (...a: never[]) => Error>(Cls: T, status: number, headers: Record<string, string> = {}) =>
  new (Cls as unknown as new (s: number, e: object, m: string, h: Headers) => Error)(status, { type: 'error' }, `boom ${status}`, hdr(headers));

it('keeps the translation SDK silent when ANTHROPIC_LOG is debug', async () => {
  vi.stubEnv('ANTHROPIC_LOG', 'debug');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('example provider error body', { status: 400 })));
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  try {
    await expect(ClaudeTranslator.fromApiKey('test-key').translate(REQ)).rejects.toMatchObject({
      code: 'TRANSLATION_FAILED',
      message: expect.stringContaining('HTTP 400'),
    });
    expect(debug.mock.calls.length).toBe(0);
  } finally {
    debug.mockRestore();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
});

describe('request parameters', () => {
  it('uses the configured model, thinking disabled, streaming, no assistant prefill, small max_tokens', async () => {
    const { translator, calls } = make([{ deltas: ['I will send the report by Friday.'] }], { model: 'claude-haiku-5-5' });
    const res = await translator.translate(REQ);
    expect(calls).toHaveLength(1);
    const body = calls[0]!.body;
    expect(body.model).toBe('claude-haiku-5-5');
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.max_tokens).toBe(300);
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.role).toBe('user'); // last message is the user turn: no prefill
    expect('temperature' in body).toBe(false);
    expect(res).toMatchObject({
      segmentId: 'seg-000007',
      text: 'I will send the report by Friday.',
      targetLanguage: 'en',
      model: 'claude-haiku-5-5',
    });
    expect(res.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('defaults to claude-haiku-5-5 and scales max_tokens for very long input (capped)', async () => {
    const { translator, calls } = make([{ deltas: ['x'] }]);
    expect(translator.model).toBe('claude-haiku-5-5');
    await translator.translate({ ...REQ, text: 'a'.repeat(900) });
    await translator.translate({ ...REQ, text: 'a'.repeat(5000) });
    expect(calls[0]?.body.max_tokens).toBe(900);
    expect(calls[1]?.body.max_tokens).toBe(1024);
  });

  it('system prompt names the languages; unknown source asks for auto-detect', () => {
    expect(buildSystemPrompt('tr', 'en')).toContain('from Turkish to English');
    expect(buildSystemPrompt(null, 'tr')).toContain('auto-detect');
    expect(buildSystemPrompt(null, 'tr')).toContain('to Turkish');
    expect(buildSystemPrompt('tr', 'en')).toContain('Output only the translation');
    expect(buildSystemPrompt('tr', 'en').length).toBeLessThan(700);
  });

  it('user message: context first (delimited, one line each), sentence last', () => {
    const msg = buildUserMessage({ ...REQ, context: [{ text: 'multi\nline  text', language: null }, ...REQ.context] });
    expect(msg.indexOf('<context>')).toBeLessThan(msg.indexOf('<sentence>'));
    expect(msg).toContain('- (??) multi line text');
    expect(msg).toContain('- (tr) Ahmet sordu.');
    expect(msg.endsWith('<sentence>\nCuma gününe kadar raporu göndereceğim.\n</sentence>')).toBe(true);
  });

  it('omits the context block when there is none', () => {
    expect(buildUserMessage({ ...REQ, context: [] })).toBe('<sentence>\nCuma gününe kadar raporu göndereceğim.\n</sentence>');
  });

  it('sends the system prompt and user message built from the request', async () => {
    const { translator, calls } = make([{ deltas: ['ok'] }]);
    await translator.translate(REQ);
    expect(calls[0]?.body.system).toBe(buildSystemPrompt('tr', 'en'));
    expect(calls[0]?.body.messages[0]?.content).toBe(buildUserMessage(REQ));
  });
});

describe('streaming and output cleaning', () => {
  it('forwards the full text so far through onPartial', async () => {
    const { translator } = make([{ deltas: ['I will ', 'send the ', 'report.'] }]);
    const partials: string[] = [];
    const res = await translator.translate(REQ, { onPartial: (t) => partials.push(t) });
    expect(partials).toEqual(['I will', 'I will send the', 'I will send the report.']);
    expect(res.text).toBe('I will send the report.');
  });

  it('a throwing onPartial does not break the translation', async () => {
    const { translator } = make([{ deltas: ['Hi'] }]);
    const res = await translator.translate(REQ, {
      onPartial: () => {
        throw new Error('consumer bug');
      },
    });
    expect(res.text).toBe('Hi');
  });

  it('trims, and strips wrapping quotes and a "Translation:" label', () => {
    expect(cleanTranslation('  Hello there.\n', 'Merhaba')).toBe('Hello there.');
    expect(cleanTranslation('"Hello there."', 'Merhaba')).toBe('Hello there.');
    expect(cleanTranslation('“Hello there.”', 'Merhaba')).toBe('Hello there.');
    expect(cleanTranslation('Translation: Hello there.', 'Merhaba')).toBe('Hello there.');
    expect(cleanTranslation('Çeviri: Hello', 'Merhaba')).toBe('Hello');
  });

  it('keeps quotes that belong to the content', () => {
    expect(cleanTranslation('"Yes," he said, "no."', 'Evet dedi')).toBe('"Yes," he said, "no."');
    expect(cleanTranslation('"Quoted source"', '"Alıntı"')).toBe('"Quoted source"');
    expect(cleanTranslation('Translation: x', 'Translation: y')).toBe('Translation: x');
  });

  it('max_tokens stop still returns the (truncated) text', async () => {
    const { translator } = make([{ deltas: ['Partial text'], stop_reason: 'max_tokens' }]);
    expect((await translator.translate(REQ)).text).toBe('Partial text');
  });

  it('joins several text blocks and ignores non-text blocks', async () => {
    const { translator } = make([
      { content: [{ type: 'thinking' }, { type: 'text', text: 'Hello ' }, { type: 'text', text: 'world' }] },
    ]);
    expect((await translator.translate(REQ)).text).toBe('Hello world');
  });
});

describe('refusal and empty output', () => {
  it('stop_reason refusal -> TRANSLATION_REFUSED, not retried', async () => {
    const { translator, calls } = make([{ deltas: [], stop_reason: 'refusal', content: [] }, { deltas: ['never'] }]);
    const err = await translator.translate(REQ).catch((e) => e);
    expect(isProviderError(err)).toBe(true);
    expect(err).toMatchObject({ code: 'TRANSLATION_REFUSED', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('empty output is a retryable failure that is retried once', async () => {
    const { translator, calls } = make([{ deltas: ['  '] }, { deltas: ['Fine.'] }]);
    expect((await translator.translate(REQ)).text).toBe('Fine.');
    expect(calls).toHaveLength(2);
  });
});

describe('errors and retry policy', () => {
  it('401 -> LLM_AUTH_FAILED, no retry, key not in message', async () => {
    const { translator, calls } = make([{ error: apiErr(Anthropic.AuthenticationError, 401) }, { deltas: ['x'] }]);
    const err = await translator.translate(REQ).catch((e) => e);
    expect(err).toMatchObject({ code: 'LLM_AUTH_FAILED', retryable: false });
    expect(calls).toHaveLength(1);
    expect(err.message).not.toContain('sk-secret-key');
  });

  it('403 -> LLM_AUTH_FAILED; 402 -> LLM_AUTH_FAILED', async () => {
    for (const Cls of [Anthropic.PermissionDeniedError, Anthropic.PaymentRequiredError]) {
      const status = Cls === Anthropic.PermissionDeniedError ? 403 : 402;
      const { translator } = make([{ error: apiErr(Cls, status) }]);
      await expect(translator.translate(REQ)).rejects.toMatchObject({ code: 'LLM_AUTH_FAILED', retryable: false });
    }
  });

  it('400 -> TRANSLATION_FAILED non-retryable, no retry', async () => {
    const { translator, calls } = make([{ error: apiErr(Anthropic.BadRequestError, 400) }]);
    await expect(translator.translate(REQ)).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('429 is retried once and can succeed', async () => {
    const { translator, calls } = make([{ error: apiErr(Anthropic.RateLimitError, 429, { 'retry-after': '0' }) }, { deltas: ['Done.'] }]);
    expect((await translator.translate(REQ)).text).toBe('Done.');
    expect(calls).toHaveLength(2);
  });

  it('two 429s -> TRANSLATION_RATE_LIMITED (retryable) with retryAfterMs, exactly 2 calls', async () => {
    const e = apiErr(Anthropic.RateLimitError, 429, { 'retry-after-ms': '10' });
    const { translator, calls } = make([{ error: e }, { error: e }, { deltas: ['x'] }]);
    const err = await translator.translate(REQ).catch((x) => x);
    expect(err).toMatchObject({ code: 'TRANSLATION_RATE_LIMITED', retryable: true, retryAfterMs: 10 });
    expect(calls).toHaveLength(2);
  });

  it('retry-after above 2 s is not waited for: fails immediately with the hint', async () => {
    const e = apiErr(Anthropic.RateLimitError, 429, { 'retry-after': '30' });
    const { translator, calls } = make([{ error: e }, { deltas: ['x'] }]);
    const err = await translator.translate(REQ).catch((x) => x);
    expect(err).toMatchObject({ code: 'TRANSLATION_RATE_LIMITED', retryAfterMs: 30000 });
    expect(calls).toHaveLength(1);
  });

  it('529 overloaded -> rate-limited code, retryable', async () => {
    const e = apiErr(Anthropic.OverloadedError, 529);
    const { translator, calls } = make([{ error: e }, { error: e }]);
    await expect(translator.translate(REQ)).rejects.toMatchObject({ code: 'TRANSLATION_RATE_LIMITED', retryable: true });
    expect(calls).toHaveLength(2);
  });

  it('500 is retried once; a second 500 -> TRANSLATION_FAILED retryable', async () => {
    const e = apiErr(Anthropic.InternalServerError, 500);
    const { translator, calls } = make([{ error: e }, { error: e }]);
    await expect(translator.translate(REQ)).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', retryable: true });
    expect(calls).toHaveLength(2);
  });

  it('connection errors are retried once', async () => {
    const conn = new Anthropic.APIConnectionError({ message: 'socket hang up' });
    const { translator, calls } = make([{ error: conn }, { deltas: ['Back.'] }]);
    expect((await translator.translate(REQ)).text).toBe('Back.');
    expect(calls).toHaveLength(2);
  });

  it('unknown errors -> TRANSLATION_FAILED non-retryable, no retry; secrets are scrubbed', async () => {
    const { translator, calls } = make([{ error: new Error('weird sk-secret-key failure') }]);
    const err = await translator.translate(REQ).catch((e) => e);
    expect(err).toMatchObject({ code: 'TRANSLATION_FAILED', retryable: false });
    expect(err.message).not.toContain('sk-secret-key');
    expect(calls).toHaveLength(1);
  });
});

describe('timeout and abort', () => {
  it('a hung attempt times out (TRANSLATION_TIMEOUT), is retried once, then fails; stream aborted', async () => {
    const { translator, calls } = make([{ hang: true }, { hang: true }, { deltas: ['x'] }], { timeoutMs: 40 });
    const err = await translator.translate(REQ).catch((e) => e);
    expect(err).toMatchObject({ code: 'TRANSLATION_TIMEOUT', retryable: true });
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.aborted)).toBe(true);
    expect(calls.every((c) => c.signal?.aborted)).toBe(true);
  });

  it('timeout then success on the retry', async () => {
    const { translator, calls } = make([{ hang: true }, { deltas: ['Late but fine.'] }], { timeoutMs: 40 });
    expect((await translator.translate(REQ)).text).toBe('Late but fine.');
    expect(calls).toHaveLength(2);
  });

  it('a stream that ignores the abort signal still times out', async () => {
    const { translator } = make([{ delayMs: 500, deltas: ['too late'] }], { timeoutMs: 30 });
    const started = Date.now();
    await expect(translator.translate(REQ)).rejects.toMatchObject({ code: 'TRANSLATION_TIMEOUT' });
    expect(Date.now() - started).toBeLessThan(450);
  });

  it('caller abort before the call -> rejects without calling the API', async () => {
    const { translator, calls } = make([{ deltas: ['x'] }]);
    const c = new AbortController();
    c.abort();
    await expect(translator.translate(REQ, { signal: c.signal })).rejects.toMatchObject({
      code: 'TRANSLATION_FAILED',
      retryable: false,
    });
    expect(calls).toHaveLength(0);
  });

  it('caller abort mid-flight -> rejects non-retryable, no retry, upstream aborted', async () => {
    const { translator, calls } = make([{ hang: true }, { deltas: ['x'] }], { timeoutMs: 5000 });
    const c = new AbortController();
    const p = translator.translate(REQ, { signal: c.signal });
    setTimeout(() => c.abort(), 20);
    await expect(p).rejects.toMatchObject({ code: 'TRANSLATION_FAILED', retryable: false, message: 'Translation aborted' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.aborted).toBe(true);
  });

  it('caller abort during the retry backoff stops the retry', async () => {
    const e = apiErr(Anthropic.InternalServerError, 500);
    const { translator, calls } = make([{ error: e }, { deltas: ['x'] }], { retryBackoffMs: 500 });
    const c = new AbortController();
    const p = translator.translate(REQ, { signal: c.signal });
    setTimeout(() => c.abort(), 30);
    await expect(p).rejects.toMatchObject({ message: 'Translation aborted' });
    expect(calls).toHaveLength(1);
  });

  it('latencyMs covers the retry', async () => {
    vi.useFakeTimers();
    try {
      const e = apiErr(Anthropic.InternalServerError, 500);
      const { translator } = make([{ error: e }, { deltas: ['ok'] }], { retryBackoffMs: 300 });
      const p = translator.translate(REQ);
      await vi.advanceTimersByTimeAsync(300);
      const res = await p;
      expect(res.latencyMs).toBeGreaterThanOrEqual(300);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('retryAfterFromHeaders', () => {
  it('parses ms and seconds, prefers ms, ignores junk', () => {
    expect(retryAfterFromHeaders(hdr({ 'retry-after-ms': '250', 'retry-after': '5' }))).toBe(250);
    expect(retryAfterFromHeaders(hdr({ 'retry-after': '1.5' }))).toBe(1500);
    expect(retryAfterFromHeaders(hdr({ 'retry-after': 'soon' }))).toBeUndefined();
    expect(retryAfterFromHeaders(hdr({}))).toBeUndefined();
    expect(retryAfterFromHeaders(undefined)).toBeUndefined();
  });
});

describe('ClaudeTranslator.fromApiKey', () => {
  it('builds without network and reports its model', () => {
    const t = ClaudeTranslator.fromApiKey('sk-secret-key', { model: 'm1' });
    expect(t.model).toBe('m1');
    expect(JSON.stringify(t)).not.toContain('sk-secret-key');
  });
});
