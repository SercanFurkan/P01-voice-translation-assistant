import type {
  TranslationMessageLike,
  TranslationRequestBody,
  TranslationStreamLike,
  TranslatorClient,
} from '../../src/translate/claude-translator';

export interface FakeAttempt {
  /** Text deltas to stream before finishing. */
  deltas?: string[];
  stop_reason?: string | null;
  /** Override the final content (default: one text block with all deltas). */
  content?: TranslationMessageLike['content'];
  /** Reject finalMessage() with this error (after the deltas). */
  error?: unknown;
  /** Never settle until aborted (simulates a hung request). */
  hang?: boolean;
  /** Delay before finishing (ms). */
  delayMs?: number;
}

export interface RecordedCall {
  body: TranslationRequestBody;
  signal: AbortSignal | undefined;
  aborted: boolean;
}

/** Scripted fake of `client.messages.stream`; each call consumes the next scripted attempt. */
export function createFakeClient(script: FakeAttempt[]): { client: TranslatorClient; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  let index = 0;
  const client: TranslatorClient = {
    messages: {
      stream(body, options) {
        const attempt = script[Math.min(index, script.length - 1)] ?? {};
        index++;
        const record: RecordedCall = { body, signal: options?.signal, aborted: false };
        calls.push(record);
        return new FakeStream(attempt, record);
      },
    },
  };
  return { client, calls };
}

class FakeStream implements TranslationStreamLike {
  private listener: ((delta: string, snapshot: string) => void) | undefined;
  constructor(
    private readonly attempt: FakeAttempt,
    private readonly record: RecordedCall,
  ) {}

  on(_event: 'text', listener: (delta: string, snapshot: string) => void): this {
    this.listener = listener;
    return this;
  }

  abort(): void {
    this.record.aborted = true;
  }

  async finalMessage(): Promise<TranslationMessageLike> {
    const { attempt } = this;
    let snapshot = '';
    for (const d of attempt.deltas ?? []) {
      snapshot += d;
      this.listener?.(d, snapshot);
    }
    if (attempt.hang) {
      await new Promise<never>((_, reject) => {
        this.record.signal?.addEventListener('abort', () => reject(new Error('fake aborted')), { once: true });
      });
    }
    if (attempt.delayMs) await new Promise((r) => setTimeout(r, attempt.delayMs));
    if (attempt.error !== undefined) throw attempt.error;
    return {
      content: attempt.content ?? [{ type: 'text', text: snapshot }],
      stop_reason: attempt.stop_reason === undefined ? 'end_turn' : attempt.stop_reason,
    };
  }
}
