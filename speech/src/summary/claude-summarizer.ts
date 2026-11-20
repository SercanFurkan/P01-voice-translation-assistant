import Anthropic from '@anthropic-ai/sdk';
import type { MeetingSummary, SummarizeOptions, Summarizer, SummaryRequest } from '@p01/shared';
import { DEFAULTS } from '../env';
import type { SummaryEffort } from '../env';
import { SpeechError } from '../errors';
import { abortedError, mapAnthropicError } from '../llm-errors';
import { buildSummarySystemPrompt, buildSummaryUserMessage } from './prompt';
import { SUMMARY_JSON_SCHEMA, parseJsonLoose, validateSummaryBody } from './schema';

/** Beta flag for server-side refusal fallback (with `fallbacks: "default"`). */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
export const SUMMARY_MAX_TOKENS = 16_000;

/* Minimal structural view of the SDK (lets tests inject a fake client). */

export interface SummaryMessageLike {
  content: ReadonlyArray<{ type: string; text?: string }>;
  stop_reason: string | null;
  model?: string;
}

export interface SummaryStreamLike {
  finalMessage(): Promise<SummaryMessageLike>;
  abort(): void;
}

export interface SummaryRequestBody {
  model: string;
  max_tokens: number;
  betas: string[];
  fallbacks: 'default';
  output_config: { effort: SummaryEffort; format: { type: 'json_schema'; schema: Record<string, unknown> } };
  system: string;
  messages: Array<{ role: 'user'; content: string }>;
}

export interface SummarizerClient {
  beta: {
    messages: {
      stream(body: SummaryRequestBody, options?: { signal?: AbortSignal }): SummaryStreamLike;
    };
  };
}

export interface ClaudeSummarizerOptions {
  client: SummarizerClient;
  model?: string;
  effort?: SummaryEffort;
  /** Timeout of the whole summary call. Default 120 s. Timeouts are not retried automatically. */
  timeoutMs?: number;
  /** Wait before the single retry when the error has no retry-after. Default 1000 ms. */
  retryBackoffMs?: number;
  secrets?: readonly string[];
}

const MAX_RETRY_AFTER_MS = 5000;

/**
 * End-of-meeting summary on the strongest Claude model, as structured JSON.
 * - Opus: thinking cannot be disabled (omitted -> adaptive); depth is controlled by `output_config.effort`;
 * - no forced tool_choice; server-side refusal fallback via beta + `fallbacks: "default"`;
 * - streaming + finalMessage() (long output), `stop_reason` checked BEFORE parsing;
 * - invalid items in the model's JSON are dropped rather than failing the whole summary;
 * - one automatic retry for rate-limit / overload / 5xx / connection errors; the user retries timeouts.
 */
export class ClaudeSummarizer implements Summarizer {
  readonly model: string;
  private readonly client: SummarizerClient;
  private readonly effort: SummaryEffort;
  private readonly timeoutMs: number;
  private readonly retryBackoffMs: number;
  private readonly secrets: readonly string[];

  constructor(options: ClaudeSummarizerOptions) {
    this.client = options.client;
    this.model = options.model ?? DEFAULTS.summaryModel;
    this.effort = options.effort ?? DEFAULTS.summaryEffort;
    this.timeoutMs = options.timeoutMs ?? DEFAULTS.summaryTimeoutMs;
    this.retryBackoffMs = options.retryBackoffMs ?? 1000;
    this.secrets = options.secrets ?? [];
  }

  static fromApiKey(apiKey: string, options: Omit<ClaudeSummarizerOptions, 'client' | 'secrets'> = {}): ClaudeSummarizer {
    // maxRetries 0: we own retry timing. The SDK's own timeout is replaced by ours (long streams).
    // The SDK's debug logs include request and error bodies.
    const client = new Anthropic({ apiKey, maxRetries: 0, logLevel: 'off' });
    return new ClaudeSummarizer({ ...options, client: client as unknown as SummarizerClient, secrets: [apiKey] });
  }

  /** Never expose the client or the key via JSON.stringify / logging of this object. */
  toJSON(): Record<string, unknown> {
    return { model: this.model, effort: this.effort };
  }

  async summarize(request: SummaryRequest, options: SummarizeOptions = {}): Promise<MeetingSummary> {
    const usable = request.segments.filter((s) => s.text.trim().length > 0);
    if (usable.length === 0) {
      throw new SpeechError('TRANSCRIPT_EMPTY', 'Nothing was transcribed, so there is nothing to summarize', {
        retryable: false,
      });
    }
    const signal = options.signal;
    for (let attempt = 1; attempt <= 2; attempt++) {
      if (signal?.aborted) throw abortedError('summary');
      try {
        return await this.attempt(request, options);
      } catch (e) {
        const error = e instanceof SpeechError ? e : mapAnthropicError(e, this.ctx(false, signal));
        const retryAutomatically = error.retryable && error.code !== 'SUMMARY_TIMEOUT';
        if (!retryAutomatically || attempt === 2 || signal?.aborted) throw error;
        const wait = error.retryAfterMs ?? this.retryBackoffMs;
        if (wait > MAX_RETRY_AFTER_MS) throw error;
        await sleep(wait, signal);
      }
    }
    /* c8 ignore next */
    throw new SpeechError('SUMMARY_FAILED', 'Summary failed');
  }

  private ctx(timedOut: boolean, callerSignal: AbortSignal | undefined) {
    return {
      use: 'summary' as const,
      timedOut,
      timeoutMs: this.timeoutMs,
      callerSignal,
      secrets: this.secrets,
    };
  }

  private async attempt(request: SummaryRequest, options: SummarizeOptions): Promise<MeetingSummary> {
    const body: SummaryRequestBody = {
      model: this.model,
      max_tokens: SUMMARY_MAX_TOKENS,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      output_config: {
        effort: this.effort,
        format: { type: 'json_schema', schema: SUMMARY_JSON_SCHEMA as unknown as Record<string, unknown> },
      },
      system: buildSummarySystemPrompt(request.language),
      messages: [{ role: 'user', content: buildSummaryUserMessage(request) }],
    };

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, this.timeoutMs);
    const onCallerAbort = (): void => controller.abort();
    options.signal?.addEventListener('abort', onCallerAbort, { once: true });

    let rejectOnAbort!: (e: Error) => void;
    const aborted = new Promise<never>((_, reject) => {
      rejectOnAbort = reject;
    });
    aborted.catch(() => undefined);
    const onAbort = (): void => rejectOnAbort(new Error('aborted'));
    controller.signal.addEventListener('abort', onAbort, { once: true });

    let stream: SummaryStreamLike | undefined;
    try {
      stream = this.client.beta.messages.stream(body, { signal: controller.signal });
      const message = await Promise.race([stream.finalMessage(), aborted]);
      return this.toSummary(request, message);
    } catch (e) {
      if (e instanceof SpeechError) throw e;
      throw mapAnthropicError(e, this.ctx(timedOut, options.signal));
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

  /** Check stop_reason FIRST, then parse and validate. */
  private toSummary(request: SummaryRequest, message: SummaryMessageLike): MeetingSummary {
    if (message.stop_reason === 'refusal') {
      throw new SpeechError('SUMMARY_REFUSED', 'The summary model declined to summarize this meeting', { retryable: false });
    }
    if (message.stop_reason === 'max_tokens') {
      throw new SpeechError('SUMMARY_FAILED', 'The summary was cut off because it got too long', { retryable: false });
    }
    if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'stop_sequence') {
      throw new SpeechError('SUMMARY_FAILED', `The summary model stopped unexpectedly (${message.stop_reason ?? 'no stop reason'})`, {
        retryable: true,
      });
    }
    const text = message.content
      .filter((b) => b.type === 'text')
      .map((b) => b.text ?? '')
      .join('');
    const parsed = parseJsonLoose(text);
    const known = new Set(request.segments.map((s) => s.id));
    const body = validateSummaryBody(parsed, known);
    if (body === null) {
      throw new SpeechError('SUMMARY_FAILED', 'The summary model returned an unusable result', { retryable: true });
    }
    return {
      sessionId: request.sessionId,
      language: request.language,
      title: body.title,
      overview: body.overview,
      keyPoints: body.keyPoints,
      decisions: body.decisions,
      actionItems: body.actionItems,
      generatedAt: new Date().toISOString(),
      model: typeof message.model === 'string' && message.model.length > 0 ? message.model : this.model,
    };
  }
}

function sleep(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortedError('summary'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(abortedError('summary'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}
