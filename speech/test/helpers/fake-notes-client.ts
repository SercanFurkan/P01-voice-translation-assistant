/** Scripted fakes for the notes clients: each call consumes the next scripted attempt. */
export interface FakeNotesAttempt {
  /** Final message text (one text block). */
  text?: string;
  stop_reason?: string | null;
  content?: Array<{ type: string; text?: string }>;
  usage?: { input_tokens?: number; output_tokens?: number };
  model?: string;
  /** Reject with this error. */
  error?: unknown;
  /** Never settle until aborted. */
  hang?: boolean;
  delayMs?: number;
}

export interface FakeNotesCall {
  body: Record<string, any>;
  signal: AbortSignal | undefined;
  aborted: boolean;
}

function settle(attempt: FakeNotesAttempt, record: FakeNotesCall) {
  return async () => {
    if (attempt.hang) {
      await new Promise<never>((_, reject) => {
        record.signal?.addEventListener('abort', () => reject(new Error('fake aborted')), { once: true });
      });
    }
    if (attempt.delayMs) await new Promise((r) => setTimeout(r, attempt.delayMs));
    if (attempt.error !== undefined) throw attempt.error;
    return {
      content: attempt.content ?? [{ type: 'text', text: attempt.text ?? '' }],
      stop_reason: attempt.stop_reason === undefined ? 'end_turn' : attempt.stop_reason,
      ...(attempt.usage ? { usage: attempt.usage } : {}),
      ...(attempt.model ? { model: attempt.model } : {}),
    };
  };
}

/** Fake with `beta.messages.stream` (final notes). */
export function createFakeStreamClient(script: FakeNotesAttempt[]) {
  const calls: FakeNotesCall[] = [];
  let index = 0;
  const client = {
    beta: {
      messages: {
        stream(body: any, options?: { signal?: AbortSignal }) {
          const attempt = script[Math.min(index, script.length - 1)] ?? {};
          index++;
          const record: FakeNotesCall = { body, signal: options?.signal, aborted: false };
          calls.push(record);
          return { finalMessage: settle(attempt, record), abort: () => void (record.aborted = true) };
        },
      },
    },
  };
  return { client, calls };
}

/** Fake with `messages.create` (live notes, notes translation). */
export function createFakeCreateClient(script: FakeNotesAttempt[]) {
  const calls: FakeNotesCall[] = [];
  let index = 0;
  const client = {
    messages: {
      create(body: any, options?: { signal?: AbortSignal }) {
        const attempt = script[Math.min(index, script.length - 1)] ?? {};
        index++;
        const record: FakeNotesCall = { body, signal: options?.signal, aborted: false };
        calls.push(record);
        return settle(attempt, record)();
      },
    },
  };
  return { client, calls };
}
