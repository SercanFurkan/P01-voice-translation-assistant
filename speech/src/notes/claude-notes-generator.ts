import Anthropic from '@anthropic-ai/sdk';
import type { MeetingNotes, NotesCallOptions, NotesGenerator, NotesRequest } from '@p01/shared';
import { DEFAULTS } from '../env';
import type { SummaryEffort } from '../env';
import { SpeechError } from '../errors';
import { abortedError, mapAnthropicError } from '../llm-errors';
import { messageText, reportUsage, runTimedAttempt, withRetry } from './call';
import type { UsageLike } from './call';
import { buildCompactTranscript, isUsableSegment } from './compact';
import { bookmarkBlockLines } from './bookmarks';
import { glossaryBlockLines } from './glossary';
import { parseJsonLoose } from './json';
import { buildFinalSystemPrompt } from './prompt-final';
import { notesSchemaFor } from './schema';
import { buildAttribution } from './speakers';
import type { Attribution } from './speakers';
import { validateNotesBody } from './validate';

/** Beta flag for server-side refusal fallback (with `fallbacks: "default"`). */
export const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
export const FINAL_NOTES_MAX_TOKENS = 16_000;

/* Minimal structural view of the SDK (lets tests inject a fake client). */

export interface NotesMessageLike {
  content: ReadonlyArray<{ type: string; text?: string }>;
  stop_reason: string | null;
  model?: string;
  usage?: UsageLike;
}

export interface NotesStreamLike {
  finalMessage(): Promise<NotesMessageLike>;
  abort(): void;
}

/** Final notes request body: Opus, no `thinking` field (always adaptive), effort via output_config. */
export interface FinalNotesRequestBody {
  model: string;
  max_tokens: number;
  betas: string[];
  fallbacks: 'default';
  output_config: { effort: SummaryEffort; format: { type: 'json_schema'; schema: Record<string, unknown> } };
  system: string;
  messages: Array<{ role: 'user'; content: string }>;
}

export interface NotesGeneratorClient {
  beta: {
    messages: {
      stream(body: FinalNotesRequestBody, options?: { signal?: AbortSignal }): NotesStreamLike;
    };
  };
}

export interface ClaudeNotesGeneratorOptions {
  client: NotesGeneratorClient;
  model?: string;
  effort?: SummaryEffort;
  /** Timeout of ONE attempt. Default 240 s. Timeouts are not retried automatically. */
  timeoutMs?: number;
  /** Wait before the single retry when the error has no retry-after. Default 1000 ms. */
  retryBackoffMs?: number;
  secrets?: readonly string[];
}

const MAX_RETRY_AFTER_MS = 5000;

/**
 * End-of-meeting smart notes on the strongest Claude model, as structured JSON.
 * - Opus: thinking can't be disabled (field omitted -> adaptive); depth via `output_config.effort`;
 * - server-side refusal fallback via beta + `fallbacks: "default"`;
 * - streaming + finalMessage() (long output); `stop_reason` is checked BEFORE parsing;
 * - input is the compact transcript: originals only, no translations/ids/timestamps;
 * - invalid items in the model's JSON are dropped rather than failing the whole notes;
 * - one automatic retry for rate-limit / overload / 5xx / connection errors; timeouts are not retried.
 */
export class ClaudeNotesGenerator implements NotesGenerator {
  readonly model: string;
  private readonly client: NotesGeneratorClient;
  private readonly effort: SummaryEffort;
  private readonly timeoutMs: number;
  private readonly retryBackoffMs: number;
  private readonly secrets: readonly string[];

  constructor(options: ClaudeNotesGeneratorOptions) {
    this.client = options.client;
    this.model = options.model ?? DEFAULTS.summaryModel;
    this.effort = options.effort ?? DEFAULTS.summaryEffort;
    this.timeoutMs = options.timeoutMs ?? DEFAULTS.summaryTimeoutMs;
    this.retryBackoffMs = options.retryBackoffMs ?? 1000;
    this.secrets = options.secrets ?? [];
  }

  static fromApiKey(
    apiKey: string,
    options: Omit<ClaudeNotesGeneratorOptions, 'client' | 'secrets'> = {},
  ): ClaudeNotesGenerator {
    // maxRetries 0: we own retry timing. logLevel off: SDK debug logs include request and error bodies.
    const client = new Anthropic({ apiKey, maxRetries: 0, logLevel: 'off' });
    return new ClaudeNotesGenerator({ ...options, client: client as unknown as NotesGeneratorClient, secrets: [apiKey] });
  }

  /** Never expose the client or the key via JSON.stringify / logging of this object. */
  toJSON(): Record<string, unknown> {
    return { model: this.model, effort: this.effort };
  }

  async generate(request: NotesRequest, options: NotesCallOptions = {}): Promise<MeetingNotes> {
    if (!request.segments.some(isUsableSegment)) {
      throw new SpeechError('TRANSCRIPT_EMPTY', 'Nothing was transcribed, so there are no notes to write', {
        retryable: false,
      });
    }
    return withRetry({
      maxAttempts: 2,
      signal: options.signal,
      backoffMs: this.retryBackoffMs,
      maxRetryAfterMs: MAX_RETRY_AFTER_MS,
      abortedError: () => abortedError('notes'),
      attempt: () => this.attempt(request, options),
    });
  }

  private buildBody(request: NotesRequest, attribution: Attribution | null): FinalNotesRequestBody {
    const withBookmarks = (request.bookmarks?.length ?? 0) > 0;
    return {
      model: this.model,
      max_tokens: FINAL_NOTES_MAX_TOKENS,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      output_config: {
        effort: this.effort,
        format: { type: 'json_schema', schema: notesSchemaFor(attribution !== null, withBookmarks) },
      },
      system: buildFinalSystemPrompt(request.language, attribution !== null, (request.glossary?.length ?? 0) > 0, withBookmarks),
      messages: [
        {
          role: 'user',
          content: buildCompactTranscript(request.config, request.startedAt, request.language, request.segments, attribution, glossaryBlockLines(request.glossary), bookmarkBlockLines(request.bookmarks, request.segments)),
        },
      ],
    };
  }

  private attempt(request: NotesRequest, options: NotesCallOptions): Promise<MeetingNotes> {
    let stream: NotesStreamLike | undefined;
    const attribution = buildAttribution(request.speakers, request.segments);
    return runTimedAttempt({
      timeoutMs: this.timeoutMs,
      callerSignal: options.signal,
      mapError: (e, timedOut) =>
        mapAnthropicError(e, {
          use: 'notes',
          timedOut,
          timeoutMs: this.timeoutMs,
          callerSignal: options.signal,
          secrets: this.secrets,
        }),
      onAbort: () => stream?.abort(),
      run: async ({ signal, aborted }) => {
        stream = this.client.beta.messages.stream(this.buildBody(request, attribution), { signal });
        const message = await Promise.race([stream.finalMessage(), aborted]);
        reportUsage(message.usage, options);
        return this.toNotes(request, message, attribution);
      },
    });
  }

  /** Check stop_reason FIRST, then parse and validate. */
  private toNotes(request: NotesRequest, message: NotesMessageLike, attribution: Attribution | null): MeetingNotes {
    if (message.stop_reason === 'refusal') {
      throw new SpeechError('NOTES_REFUSED', 'The notes model declined to write notes for this meeting', {
        retryable: false,
      });
    }
    if (message.stop_reason === 'max_tokens') {
      throw new SpeechError('NOTES_FAILED', 'The notes were cut off because they got too long', { retryable: false });
    }
    if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'stop_sequence') {
      throw new SpeechError(
        'NOTES_FAILED',
        `The notes model stopped unexpectedly (${message.stop_reason ?? 'no stop reason'})`,
        { retryable: true },
      );
    }
    const parsed = parseJsonLoose(messageText(message.content));
    const body = validateNotesBody(parsed, request.segments, 'final', request.language, attribution, request.bookmarks ?? []);
    if (body === null) {
      throw new SpeechError('NOTES_FAILED', 'The notes model returned an unusable result', { retryable: true });
    }
    return {
      sessionId: request.sessionId,
      kind: 'final',
      language: request.language,
      origin: 'generated',
      translatedFrom: null,
      ...body,
      coveredSegmentCount: request.segments.length,
      generatedAt: new Date().toISOString(),
      model: typeof message.model === 'string' && message.model.length > 0 ? message.model : this.model,
    };
  }
}
