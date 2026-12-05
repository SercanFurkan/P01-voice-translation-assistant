import Anthropic from '@anthropic-ai/sdk';
import type { LiveNotesRequest, LiveNotesUpdater, MeetingNotes, NotesCallOptions } from '@p01/shared';
import { DEFAULTS } from '../env';
import { SpeechError } from '../errors';
import { abortedError, mapAnthropicError } from '../llm-errors';
import { messageText, reportUsage, runTimedAttempt } from './call';
import type { UsageLike } from './call';
import { parseJsonLoose } from './json';
import { buildLiveSystemPrompt, buildLiveUserMessage, selectLiveSegments } from './prompt-live';
import { withBookmarkMoments } from './bookmarks';
import { notesSchemaFor } from './schema';
import { buildAttribution } from './speakers';
import type { Attribution } from './speakers';
import { fallbackTitle, validateNotesBody } from './validate';

export const LIVE_NOTES_MAX_TOKENS = 2500;

export interface LiveMessageLike {
  content: ReadonlyArray<{ type: string; text?: string }>;
  stop_reason: string | null;
  model?: string;
  usage?: UsageLike;
}

/** Live notes request body: Haiku, thinking disabled, effort medium, json_schema output. */
export interface LiveNotesRequestBody {
  model: string;
  max_tokens: number;
  thinking: { type: 'disabled' };
  output_config: { effort: 'medium'; format: { type: 'json_schema'; schema: Record<string, unknown> } };
  system: string;
  messages: Array<{ role: 'user'; content: string }>;
}

export interface LiveNotesClient {
  messages: {
    create(body: LiveNotesRequestBody, options?: { signal?: AbortSignal }): Promise<LiveMessageLike>;
  };
}

export interface ClaudeLiveNotesUpdaterOptions {
  client: LiveNotesClient;
  model?: string;
  /** Timeout of the call. Default 30 s. */
  timeoutMs?: number;
  secrets?: readonly string[];
}

/**
 * Running notes draft during the meeting on a small model. Only the previous draft, the uncovered tail
 * (last 300 lines) and up to 3 context lines go to the model. NO retry: the next interval is the retry.
 * If there are no new lines the previous draft is returned without an API call.
 */
export class ClaudeLiveNotesUpdater implements LiveNotesUpdater {
  readonly model: string;
  private readonly client: LiveNotesClient;
  private readonly timeoutMs: number;
  private readonly secrets: readonly string[];

  constructor(options: ClaudeLiveNotesUpdaterOptions) {
    this.client = options.client;
    this.model = options.model ?? DEFAULTS.liveNotesModel;
    this.timeoutMs = options.timeoutMs ?? DEFAULTS.liveNotesTimeoutMs;
    this.secrets = options.secrets ?? [];
  }

  static fromApiKey(
    apiKey: string,
    options: Omit<ClaudeLiveNotesUpdaterOptions, 'client' | 'secrets'> = {},
  ): ClaudeLiveNotesUpdater {
    const client = new Anthropic({ apiKey, maxRetries: 0, logLevel: 'off' });
    return new ClaudeLiveNotesUpdater({ ...options, client: client as unknown as LiveNotesClient, secrets: [apiKey] });
  }

  toJSON(): Record<string, unknown> {
    return { model: this.model };
  }

  async update(request: LiveNotesRequest, options: NotesCallOptions = {}): Promise<MeetingNotes> {
    if (options.signal?.aborted) throw abortedError('notes');
    const selection = selectLiveSegments(request);
    const base = {
      sessionId: request.sessionId,
      kind: 'live' as const,
      language: request.language,
      origin: 'generated' as const,
      translatedFrom: null,
      coveredSegmentCount: request.segments.length,
    };
    if (selection.fresh.length === 0) {
      // Nothing new: no API call (cost guard).
      const prev = request.previous;
      // The user's bookmarks are added in code, so a new bookmark shows up even when there is nothing new to read.
      const moments = withBookmarkMoments(prev?.moments, request.bookmarks, request.segments);
      const { moments: _previousMoments, ...rest } = prev
        ? { ...prev, ...base }
        : {
            ...base,
            title: fallbackTitle(request.language),
            overview: '',
            keyPoints: [],
            decisions: [],
            actionItems: [],
            openQuestions: [],
            generatedAt: new Date().toISOString(),
            model: this.model,
          };
      return { ...rest, ...(moments ? { moments } : {}) } as MeetingNotes;
    }

    const attribution = buildAttribution(request.speakers, request.segments);
    const body: LiveNotesRequestBody = {
      model: this.model,
      max_tokens: LIVE_NOTES_MAX_TOKENS,
      thinking: { type: 'disabled' },
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: notesSchemaFor(attribution !== null) },
      },
      system: buildLiveSystemPrompt(request.language, attribution !== null, (request.glossary?.length ?? 0) > 0),
      messages: [{ role: 'user', content: buildLiveUserMessage(request, selection, attribution) }],
    };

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
      run: async ({ signal, aborted }) => {
        const message = await Promise.race([this.client.messages.create(body, { signal }), aborted]);
        reportUsage(message.usage, options);
        return this.toNotes(request, base, message, attribution);
      },
    });
  }

  private toNotes(
    request: LiveNotesRequest,
    base: Pick<MeetingNotes, 'sessionId' | 'kind' | 'language' | 'origin' | 'translatedFrom' | 'coveredSegmentCount'>,
    message: LiveMessageLike,
    attribution: Attribution | null,
  ): MeetingNotes {
    if (message.stop_reason === 'refusal') {
      throw new SpeechError('NOTES_REFUSED', 'The notes model declined to update the live notes', { retryable: false });
    }
    if (message.stop_reason === 'max_tokens') {
      throw new SpeechError('NOTES_FAILED', 'The live notes were cut off because they got too long', { retryable: true });
    }
    if (message.stop_reason !== 'end_turn' && message.stop_reason !== 'stop_sequence') {
      throw new SpeechError('NOTES_FAILED', `The notes model stopped unexpectedly (${message.stop_reason ?? 'no stop reason'})`, {
        retryable: true,
      });
    }
    const parsed = parseJsonLoose(messageText(message.content));
    const body = validateNotesBody(parsed, request.segments, 'live', request.language, attribution, request.bookmarks ?? []);
    if (body === null) {
      throw new SpeechError('NOTES_FAILED', 'The notes model returned an unusable result', { retryable: true });
    }
    return {
      ...base,
      ...body,
      generatedAt: new Date().toISOString(),
      model: typeof message.model === 'string' && message.model.length > 0 ? message.model : this.model,
    };
  }
}
