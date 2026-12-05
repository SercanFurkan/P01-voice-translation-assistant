import Anthropic from '@anthropic-ai/sdk';
import type { MeetingNotes, NotesCallOptions, NotesTranslationRequest, NotesTranslator } from '@p01/shared';
import { DEFAULTS } from '../env';
import { SpeechError } from '../errors';
import { abortedError, mapAnthropicError } from '../llm-errors';
import { messageText, reportUsage, runTimedAttempt, withRetry } from './call';
import type { UsageLike } from './call';
import { flattenNotes, rebuildNotes } from './flatten';
import { parseJsonLoose } from './json';
import { TRANSLATE_JSON_SCHEMA, buildTranslateSystemPrompt, buildTranslateUserMessage } from './prompt-translate';

export const NOTES_TRANSLATION_MAX_TOKENS = 4000;
/** More than this share of missing keys means the translation is unusable. */
export const MAX_MISSING_RATIO = 0.2;

export interface TranslationNotesMessageLike {
  content: ReadonlyArray<{ type: string; text?: string }>;
  stop_reason: string | null;
  model?: string;
  usage?: UsageLike;
}

export interface NotesTranslationRequestBody {
  model: string;
  max_tokens: number;
  thinking: { type: 'disabled' };
  output_config: { effort: 'medium'; format: { type: 'json_schema'; schema: Record<string, unknown> } };
  system: string;
  messages: Array<{ role: 'user'; content: string }>;
}

export interface NotesTranslatorClient {
  messages: {
    create(
      body: NotesTranslationRequestBody,
      options?: { signal?: AbortSignal },
    ): Promise<TranslationNotesMessageLike>;
  };
}

export interface ClaudeNotesTranslatorOptions {
  client: NotesTranslatorClient;
  model?: string;
  /** Timeout of ONE attempt. Default 30 s. Timeouts are not retried. */
  timeoutMs?: number;
  retryBackoffMs?: number;
  secrets?: readonly string[];
}

const MAX_RETRY_AFTER_MS = 3000;

/**
 * Translates finished notes (Haiku). The notes JSON is flattened to `{k, t}` items; the structure
 * (owners' ISO dates, sourceSegmentIds, counts) is rebuilt from the source, so the model can't change it.
 * Missing/empty keys keep the source text; more than 20% missing -> retryable NOTES_TRANSLATION_FAILED.
 * One automatic retry for retryable non-timeout errors.
 */
export class ClaudeNotesTranslator implements NotesTranslator {
  readonly model: string;
  private readonly client: NotesTranslatorClient;
  private readonly timeoutMs: number;
  private readonly retryBackoffMs: number;
  private readonly secrets: readonly string[];

  constructor(options: ClaudeNotesTranslatorOptions) {
    this.client = options.client;
    this.model = options.model ?? DEFAULTS.translationModel;
    this.timeoutMs = options.timeoutMs ?? DEFAULTS.notesTranslationTimeoutMs;
    this.retryBackoffMs = options.retryBackoffMs ?? 500;
    this.secrets = options.secrets ?? [];
  }

  static fromApiKey(
    apiKey: string,
    options: Omit<ClaudeNotesTranslatorOptions, 'client' | 'secrets'> = {},
  ): ClaudeNotesTranslator {
    const client = new Anthropic({ apiKey, maxRetries: 0, logLevel: 'off' });
    return new ClaudeNotesTranslator({ ...options, client: client as unknown as NotesTranslatorClient, secrets: [apiKey] });
  }

  toJSON(): Record<string, unknown> {
    return { model: this.model };
  }

  async translateNotes(request: NotesTranslationRequest, options: NotesCallOptions = {}): Promise<MeetingNotes> {
    return withRetry({
      maxAttempts: 2,
      signal: options.signal,
      backoffMs: this.retryBackoffMs,
      maxRetryAfterMs: MAX_RETRY_AFTER_MS,
      abortedError: () => abortedError('notes_translation'),
      attempt: () => this.attempt(request, options),
    });
  }

  private attempt(request: NotesTranslationRequest, options: NotesCallOptions): Promise<MeetingNotes> {
    const { notes, targetLanguage } = request;
    const items = flattenNotes(notes);
    if (items.length === 0) return Promise.resolve(this.assemble(request, null));

    const body: NotesTranslationRequestBody = {
      model: this.model,
      max_tokens: NOTES_TRANSLATION_MAX_TOKENS,
      thinking: { type: 'disabled' },
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: TRANSLATE_JSON_SCHEMA as unknown as Record<string, unknown> },
      },
      system: buildTranslateSystemPrompt(notes.language, targetLanguage, (request.glossary?.length ?? 0) > 0),
      messages: [{ role: 'user', content: buildTranslateUserMessage(items, request.glossary) }],
    };

    return runTimedAttempt({
      timeoutMs: this.timeoutMs,
      callerSignal: options.signal,
      mapError: (e, timedOut) =>
        mapAnthropicError(e, {
          use: 'notes_translation',
          timedOut,
          timeoutMs: this.timeoutMs,
          callerSignal: options.signal,
          secrets: this.secrets,
        }),
      run: async ({ signal, aborted }) => {
        const message = await Promise.race([this.client.messages.create(body, { signal }), aborted]);
        reportUsage(message.usage, options);
        return this.toNotes(request, message);
      },
    });
  }

  private toNotes(request: NotesTranslationRequest, message: TranslationNotesMessageLike): MeetingNotes {
    if (message.stop_reason === 'refusal') {
      throw new SpeechError('NOTES_REFUSED', 'The model declined to translate the notes', { retryable: false });
    }
    if (message.stop_reason === 'max_tokens') {
      throw new SpeechError('NOTES_TRANSLATION_FAILED', 'The translated notes were cut off because they got too long', {
        retryable: false,
      });
    }
    if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'stop_sequence') {
      throw new SpeechError(
        'NOTES_TRANSLATION_FAILED',
        `The translation model stopped unexpectedly (${message.stop_reason ?? 'no stop reason'})`,
        { retryable: true },
      );
    }
    const parsed = parseJsonLoose(messageText(message.content));
    const list = (parsed as { items?: unknown } | undefined)?.items;
    if (!Array.isArray(list)) {
      throw new SpeechError('NOTES_TRANSLATION_FAILED', 'The translation model returned an unusable result', {
        retryable: true,
      });
    }
    return this.assemble(request, list as Array<{ k?: unknown; t?: unknown }>, message.model);
  }

  private assemble(
    request: NotesTranslationRequest,
    translated: Array<{ k?: unknown; t?: unknown }> | null,
    responseModel?: string,
  ): MeetingNotes {
    const { notes, targetLanguage } = request;
    const rebuilt = rebuildNotes(notes, translated ?? []);
    if (translated !== null && rebuilt.sent > 0 && rebuilt.missing / rebuilt.sent > MAX_MISSING_RATIO) {
      throw new SpeechError(
        'NOTES_TRANSLATION_FAILED',
        `The translation was incomplete (${rebuilt.missing} of ${rebuilt.sent} items missing)`,
        { retryable: true },
      );
    }
    return {
      sessionId: notes.sessionId,
      kind: notes.kind,
      language: targetLanguage,
      origin: 'translated',
      translatedFrom: notes.language,
      ...rebuilt.notes,
      coveredSegmentCount: notes.coveredSegmentCount,
      generatedAt: notes.generatedAt,
      model: typeof responseModel === 'string' && responseModel.length > 0 ? responseModel : this.model,
    };
  }
}
