import Anthropic from '@anthropic-ai/sdk';
import type {
  TranslateOptions,
  TranslationRequest,
  TranslationResult,
  Translator,
} from '@p01/shared';
import { SpeechError } from '../errors';
import { DEFAULTS } from '../env';
import { sanitizeMessage } from '../stt/soniox/errors';
import { buildSystemPrompt, buildUserMessage, cleanTranslation } from './prompt';

/* ------------------------------------------------------------------ */
/* Minimal structural view of the SDK (lets tests inject a fake client) */
/* ------------------------------------------------------------------ */

export interface TranslationMessageLike {
  content: ReadonlyArray<{ type: string; text?: string }>;
  stop_reason: string | null;
}

export interface TranslationStreamLike {
  on(event: 'text', listener: (textDelta: string, textSnapshot: string) => void): unknown;
  finalMessage(): Promise<TranslationMessageLike>;
  abort(): void;
}

export interface TranslationRequestBody {
  model: string;
  max_tokens: number;
  thinking: { type: 'disabled' };
  system: string;
  messages: Array<{ role: 'user'; content: string }>;
}

export interface TranslatorClient {
  messages: {
    stream(body: TranslationRequestBody, options?: { signal?: AbortSignal }): TranslationStreamLike;
  };
}

export interface ClaudeTranslatorOptions {
  client: TranslatorClient;
  model?: string;
  /** Timeout of ONE attempt. Default 4000 ms. */
  timeoutMs?: number;
  /** Wait before the single retry when the error carries no retry-after. Default 300 ms. */
  retryBackoffMs?: number;
  /** Secrets (API key) scrubbed from error messages. */
  secrets?: readonly string[];
}

const MAX_RETRY_AFTER_MS = 2000;
const BASE_MAX_TOKENS = 300;
const MAX_TOKENS_CAP = 1024;

/**
 * Per-sentence translation on a small, fast Claude model.
 * - thinking disabled, streaming, no assistant prefill, SDK retries off (we own the retry);
 * - one retry for retryable errors (timeout, 429/529, 5xx, connection), after 300 ms or `retry-after`
 *   if that is <= 2 s (a longer retry-after is not waited for: the error is returned instead);
 * - `stop_reason: "refusal"` -> TRANSLATION_REFUSED (not retried); `max_tokens` still returns the text.
 */
export class ClaudeTranslator implements Translator {
  readonly model: string;
  private readonly client: TranslatorClient;
  private readonly timeoutMs: number;
  private readonly retryBackoffMs: number;
  private readonly secrets: readonly string[];

  constructor(options: ClaudeTranslatorOptions) {
    this.client = options.client;
    this.model = options.model ?? DEFAULTS.translationModel;
    this.timeoutMs = options.timeoutMs ?? DEFAULTS.translationTimeoutMs;
    this.retryBackoffMs = options.retryBackoffMs ?? 300;
    this.secrets = options.secrets ?? [];
  }

  /** Build a translator on the real SDK client (no network until translate() is called). */
  static fromApiKey(apiKey: string, options: Omit<ClaudeTranslatorOptions, 'client' | 'secrets'> = {}): ClaudeTranslator {
    const client = new Anthropic({ apiKey, maxRetries: 0 });
    return new ClaudeTranslator({ ...options, client: client as unknown as TranslatorClient, secrets: [apiKey] });
  }

  /** Never expose the client or the key via JSON.stringify / logging of this object. */
  toJSON(): Record<string, unknown> {
    return { model: this.model };
  }

  async translate(request: TranslationRequest, options: TranslateOptions = {}): Promise<TranslationResult> {
    const startedAt = Date.now();
    const signal = options.signal;
    let lastError: SpeechError | undefined;

    for (let attempt = 1; attempt <= 2; attempt++) {
      if (signal?.aborted) throw abortedError();
      try {
        const text = await this.attempt(request, options);
        return {
          segmentId: request.segmentId,
          text,
          targetLanguage: request.targetLanguage,
          model: this.model,
          latencyMs: Date.now() - startedAt,
        };
      } catch (e) {
        const error = e instanceof SpeechError ? e : this.mapError(e, false, signal);
        lastError = error;
        if (!error.retryable || attempt === 2 || signal?.aborted) throw error;
        const wait = error.retryAfterMs ?? this.retryBackoffMs;
        if (wait > MAX_RETRY_AFTER_MS) throw error;
        await sleep(wait, signal);
      }
    }
    /* c8 ignore next */
    throw lastError ?? new SpeechError('TRANSLATION_FAILED', 'Translation failed');
  }

  /** One request. Throws SpeechError. */
  private async attempt(request: TranslationRequest, options: TranslateOptions): Promise<string> {
    const body: TranslationRequestBody = {
      model: this.model,
      max_tokens: Math.min(MAX_TOKENS_CAP, Math.max(BASE_MAX_TOKENS, request.text.length)),
      thinking: { type: 'disabled' },
      system: buildSystemPrompt(request.sourceLanguage, request.targetLanguage),
      messages: [{ role: 'user', content: buildUserMessage(request) }],
    };

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onCallerAbort = (): void => controller.abort();
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });

    // Settles when our controller fires, even if the (fake or real) stream never reacts to it.
    let rejectOnAbort!: (e: Error) => void;
    const aborted = new Promise<never>((_, reject) => {
      rejectOnAbort = reject;
    });
    aborted.catch(() => undefined);
    const onAbort = (): void => rejectOnAbort(new Error('aborted'));
    controller.signal.addEventListener('abort', onAbort, { once: true });

    let stream: TranslationStreamLike | undefined;
    try {
      stream = this.client.messages.stream(body, { signal: controller.signal });
      if (options.onPartial) {
        const onPartial = options.onPartial;
        stream.on('text', (_delta, snapshot) => {
          try {
            onPartial(snapshot.trim());
          } catch {
            // never let a consumer callback break the request
          }
        });
      }
      const message = await Promise.race([stream.finalMessage(), aborted]);

      if (message.stop_reason === 'refusal') {
        throw new SpeechError('TRANSLATION_REFUSED', 'The translation model declined to translate this segment', {
          retryable: false,
        });
      }
      const raw = message.content
        .filter((b) => b.type === 'text')
        .map((b) => b.text ?? '')
        .join('');
      const text = cleanTranslation(raw, request.text);
      if (text.length === 0) {
        throw new SpeechError('TRANSLATION_FAILED', 'The translation model returned an empty result', { retryable: true });
      }
      return text;
    } catch (e) {
      if (e instanceof SpeechError) throw e;
      throw this.mapError(e, timedOut, options.signal);
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onCallerAbort);
      controller.signal.removeEventListener('abort', onAbort);
      if (timedOut || options.signal?.aborted) {
        try {
          stream?.abort();
        } catch {
          // ignore
        }
      }
    }
  }

  /** Map SDK / network errors to ProviderError (ARCHITECTURE §6.3). */
  private mapError(e: unknown, timedOut: boolean, callerSignal: AbortSignal | undefined): SpeechError {
    if (callerSignal?.aborted && !timedOut) return abortedError();
    if (timedOut) {
      return new SpeechError('TRANSLATION_TIMEOUT', `Translation timed out after ${this.timeoutMs} ms`, {
        retryable: true,
        cause: e,
      });
    }
    const detail = (): string => sanitizeMessage(e instanceof Error ? e.message : String(e), this.secrets);

    if (e instanceof Anthropic.AuthenticationError || e instanceof Anthropic.PermissionDeniedError) {
      return new SpeechError('LLM_AUTH_FAILED', `Claude API rejected the API key (HTTP ${e.status}). Check ANTHROPIC_API_KEY`, {
        retryable: false,
        cause: e,
      });
    }
    if (e instanceof Anthropic.PaymentRequiredError) {
      return new SpeechError('LLM_AUTH_FAILED', 'Claude API reports a billing problem (HTTP 402). Check the account balance', {
        retryable: false,
        cause: e,
      });
    }
    if (e instanceof Anthropic.RateLimitError || e instanceof Anthropic.OverloadedError) {
      const retryAfterMs = retryAfterFromHeaders(e.headers);
      return new SpeechError('TRANSLATION_RATE_LIMITED', `Claude API is rate limited or overloaded (HTTP ${e.status})`, {
        retryable: true,
        ...(retryAfterMs !== undefined ? { retryAfterMs } : {}),
        cause: e,
      });
    }
    if (e instanceof Anthropic.APIUserAbortError) {
      return abortedError();
    }
    if (e instanceof Anthropic.APIConnectionTimeoutError) {
      return new SpeechError('TRANSLATION_TIMEOUT', 'Claude API connection timed out', { retryable: true, cause: e });
    }
    if (e instanceof Anthropic.APIConnectionError) {
      return new SpeechError('TRANSLATION_FAILED', `Cannot reach the Claude API: ${detail()}`, { retryable: true, cause: e });
    }
    if (e instanceof Anthropic.APIError) {
      const status = e.status;
      const retryable = status === undefined || status >= 500 || status === 408 || status === 409;
      return new SpeechError('TRANSLATION_FAILED', `Claude API error (HTTP ${status ?? '?'}): ${detail()}`, {
        retryable,
        cause: e,
      });
    }
    return new SpeechError('TRANSLATION_FAILED', `Translation failed: ${detail()}`, { retryable: false, cause: e });
  }
}

function abortedError(): SpeechError {
  return new SpeechError('TRANSLATION_FAILED', 'Translation aborted', { retryable: false });
}

/** `retry-after-ms` (ms) or `retry-after` (seconds); undefined if absent/invalid. */
export function retryAfterFromHeaders(headers: Headers | undefined): number | undefined {
  if (!headers) return undefined;
  const ms = Number(headers.get('retry-after-ms'));
  if (headers.get('retry-after-ms') && Number.isFinite(ms) && ms >= 0) return Math.round(ms);
  const s = Number(headers.get('retry-after'));
  if (headers.get('retry-after') && Number.isFinite(s) && s >= 0) return Math.round(s * 1000);
  return undefined;
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError());
      return;
    }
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

