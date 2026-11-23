import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import type { NotesRequest, TranscriptSegment } from '@p01/shared';
import { ClaudeNotesGenerator } from '../src/notes/claude-notes-generator';
import type { NotesGeneratorClient } from '../src/notes/claude-notes-generator';
import { isProviderError } from '../src/errors';
import { createFakeStreamClient } from './helpers/fake-notes-client';
import type { FakeNotesAttempt } from './helpers/fake-notes-client';

function seg(index: number, text: string, language: 'tr' | 'en' | null = 'en'): TranscriptSegment {
  return {
    id: `seg-${index}`,
    index,
    text,
    language,
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    source: 'mixed',
    translation: { language: 'tr', text: 'SECRET-TRANSLATION', status: 'done' } as TranscriptSegment['translation'],
    finalizedAt: '2026-11-20T10:00:00.000Z',
  };
}

const REQ: NotesRequest = {
  sessionId: 'sess-1',
  language: 'tr',
  config: {
    sourceLanguage: 'tr',
    targetLanguage: 'en',
    bidirectional: true,
    notesLanguages: ['tr'],
    audioSources: ['mic'],
    translatePartials: false,
    liveNotes: true,
  },
  segments: [seg(0, 'Merhaba herkese.', 'tr'), seg(1, 'Ship on Friday?', 'en'), seg(2, '   ', 'en'), seg(3, 'Ahmet docs yazacak.', 'tr')],
  startedAt: '2026-11-20T14:03:00.000Z',
  endedAt: '2026-11-20T14:45:00.000Z',
};

const GOOD = JSON.stringify({
  title: 'Lansman',
  overview: 'Özet.',
  keyPoints: [{ text: 'kp', src: [1, 0] }],
  decisions: [{ text: 'Cuma çıkış', src: [1] }],
  actionItems: [{ owner: 'Ahmet', task: 'Docs yaz', due: 'cuma', src: [3, 99] }],
  openQuestions: [{ text: 'EU?', src: [] }],
});

function make(script: FakeNotesAttempt[], options: Partial<ConstructorParameters<typeof ClaudeNotesGenerator>[0]> = {}) {
  const { client, calls } = createFakeStreamClient(script);
  const gen = new ClaudeNotesGenerator({
    client: client as unknown as NotesGeneratorClient,
    retryBackoffMs: 5,
    timeoutMs: 200,
    secrets: ['sk-secret-key'],
    ...options,
  });
  return { gen, calls };
}

const apiErr = (Cls: unknown, status: number, headers: Record<string, string> = {}) =>
  new (Cls as new (s: number, e: object, m: string, h: Headers) => Error)(status, { type: 'error' }, `boom ${status}`, new Headers(headers));

describe('ClaudeNotesGenerator request', () => {
  it('sends the §12.9 body: Opus, effort, json_schema, beta fallback, no thinking, compact originals-only input', async () => {
    const { gen, calls } = make([{ text: GOOD }], { model: 'opus-x', effort: 'high' });
    await gen.generate(REQ);
    const body = calls[0]?.body as Record<string, any>;
    expect(body.model).toBe('opus-x');
    expect(body.max_tokens).toBe(16000);
    expect(body.betas).toEqual(['server-side-fallback-2026-07-01']);
    expect(body.fallbacks).toBe('default');
    expect(body).not.toHaveProperty('thinking');
    expect(body.output_config.effort).toBe('high');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body.output_config.format.schema.additionalProperties).toBe(false);
    expect(body.system).toContain('Write every field in Turkish');
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0].content).toBe(
      [
        'Meeting date: 2026-11-20',
        'Languages spoken: Turkish, English',
        'Write the notes in: Turkish',
        '<transcript>',
        '[0] (tr) Merhaba herkese.',
        '[1] (en) Ship on Friday?',
        '[3] (tr) Ahmet docs yazacak.',
        '</transcript>',
      ].join('\n'),
    );
    expect(JSON.stringify(body)).not.toContain('SECRET-TRANSLATION');
  });
});

describe('ClaudeNotesGenerator result', () => {
  it('maps the model output to MeetingNotes (src -> ids, final/generated, covered count)', async () => {
    const usages: unknown[] = [];
    const { gen } = make([{ text: GOOD, usage: { input_tokens: 1200, output_tokens: 340 }, model: 'opus-real' }]);
    const n = await gen.generate(REQ, { onUsage: (u) => usages.push(u) });
    expect(n).toMatchObject({
      sessionId: 'sess-1',
      kind: 'final',
      origin: 'generated',
      translatedFrom: null,
      language: 'tr',
      title: 'Lansman',
      overview: 'Özet.',
      coveredSegmentCount: 4,
      model: 'opus-real',
    });
    expect(n.keyPoints[0]?.sourceSegmentIds).toEqual(['seg-0', 'seg-1']);
    expect(n.actionItems[0]).toEqual({ owner: 'Ahmet', task: 'Docs yaz', due: 'cuma', sourceSegmentIds: ['seg-3'] });
    expect(Number.isNaN(Date.parse(n.generatedAt))).toBe(false);
    expect(usages).toEqual([{ inputTokens: 1200, outputTokens: 340 }]);
  });

  it('falls back to the configured model id when the response has none; tolerates a fenced JSON', async () => {
    const { gen } = make([{ text: '```json\n' + GOOD + '\n```' }], { model: 'opus-cfg' });
    expect((await gen.generate(REQ)).model).toBe('opus-cfg');
  });

  it('a throwing onUsage does not break the call', async () => {
    const { gen } = make([{ text: GOOD, usage: { input_tokens: 1, output_tokens: 1 } }]);
    await expect(gen.generate(REQ, { onUsage: () => { throw new Error('x'); } })).resolves.toBeDefined();
  });
});

describe('ClaudeNotesGenerator stop reasons and invalid output', () => {
  it('refusal -> NOTES_REFUSED, not retried', async () => {
    const { gen, calls } = make([{ stop_reason: 'refusal', text: '' }]);
    await expect(gen.generate(REQ)).rejects.toMatchObject({ code: 'NOTES_REFUSED', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('max_tokens -> non-retryable NOTES_FAILED, not retried', async () => {
    const { gen, calls } = make([{ stop_reason: 'max_tokens', text: GOOD }]);
    await expect(gen.generate(REQ)).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('unusable JSON -> retryable NOTES_FAILED, retried once, then succeeds', async () => {
    const { gen, calls } = make([{ text: 'not json' }, { text: GOOD }]);
    await expect(gen.generate(REQ)).resolves.toMatchObject({ title: 'Lansman' });
    expect(calls).toHaveLength(2);
  });

  it('no title and no overview -> NOTES_FAILED after the single retry', async () => {
    const { gen, calls } = make([{ text: '{"keyPoints":[]}' }]);
    await expect(gen.generate(REQ)).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true });
    expect(calls).toHaveLength(2);
  });

  it('unexpected stop reason is a retryable NOTES_FAILED', async () => {
    const { gen } = make([{ stop_reason: 'pause_turn' }, { stop_reason: 'pause_turn' }]);
    await expect(gen.generate(REQ)).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true });
  });
});

describe('ClaudeNotesGenerator empty transcript', () => {
  it('rejects TRANSCRIPT_EMPTY without any API call', async () => {
    const { gen, calls } = make([{ text: GOOD }]);
    await expect(gen.generate({ ...REQ, segments: [] })).rejects.toMatchObject({ code: 'TRANSCRIPT_EMPTY', retryable: false });
    await expect(gen.generate({ ...REQ, segments: [seg(0, '  ')] })).rejects.toMatchObject({ code: 'TRANSCRIPT_EMPTY' });
    expect(calls).toHaveLength(0);
  });
});

describe('ClaudeNotesGenerator errors and retry', () => {
  it('429 with retry-after is retried once and succeeds', async () => {
    const { gen, calls } = make([{ error: apiErr(Anthropic.RateLimitError, 429, { 'retry-after-ms': '5' }) }, { text: GOOD }]);
    await expect(gen.generate(REQ)).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it('5xx twice -> retryable NOTES_FAILED with exactly 2 calls', async () => {
    const { gen, calls } = make([{ error: apiErr(Anthropic.InternalServerError, 500) }]);
    await expect(gen.generate(REQ)).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true });
    expect(calls).toHaveLength(2);
  });

  it('a retry-after longer than 5 s is not waited for', async () => {
    const { gen, calls } = make([{ error: apiErr(Anthropic.RateLimitError, 429, { 'retry-after': '30' }) }]);
    await expect(gen.generate(REQ)).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true, retryAfterMs: 30000 });
    expect(calls).toHaveLength(1);
  });

  it('401 -> LLM_AUTH_FAILED, not retried, no key in the message', async () => {
    const { gen, calls } = make([{ error: apiErr(Anthropic.AuthenticationError, 401) }]);
    const err = await gen.generate(REQ).catch((e: unknown) => e);
    expect(err).toMatchObject({ code: 'LLM_AUTH_FAILED', retryable: false });
    expect(calls).toHaveLength(1);
    expect(String((err as Error).message)).not.toContain('sk-secret-key');
  });

  it('timeout -> NOTES_TIMEOUT, not retried, stream aborted', async () => {
    const { gen, calls } = make([{ hang: true }], { timeoutMs: 30 });
    await expect(gen.generate(REQ)).rejects.toMatchObject({ code: 'NOTES_TIMEOUT', retryable: true });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.aborted).toBe(true);
  });

  it('scrubs the API key from network error text', async () => {
    const { gen } = make([{ error: new Anthropic.APIConnectionError({ message: 'fail sk-secret-key here' }) }]);
    const err = (await gen.generate(REQ).catch((e: unknown) => e)) as Error;
    expect(isProviderError(err)).toBe(true);
    expect(err.message).not.toContain('sk-secret-key');
  });

  it('caller abort during the call rejects (non-retryable) and aborts the stream', async () => {
    const { gen, calls } = make([{ hang: true }], { timeoutMs: 5000 });
    const c = new AbortController();
    const p = gen.generate(REQ, { signal: c.signal });
    setTimeout(() => c.abort(), 10);
    await expect(p).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.aborted).toBe(true);
  });

  it('an already aborted signal makes no call', async () => {
    const { gen, calls } = make([{ text: GOOD }]);
    const c = new AbortController();
    c.abort();
    await expect(gen.generate(REQ, { signal: c.signal })).rejects.toMatchObject({ code: 'NOTES_FAILED' });
    expect(calls).toHaveLength(0);
  });
});

describe('ClaudeNotesGenerator construction', () => {
  it('toJSON never exposes the client or the key', () => {
    const gen = ClaudeNotesGenerator.fromApiKey('sk-secret-key', { model: 'm' });
    expect(JSON.stringify(gen)).not.toContain('sk-secret-key');
  });

  it('keeps the SDK silent when ANTHROPIC_LOG is debug', async () => {
    vi.stubEnv('ANTHROPIC_LOG', 'debug');
    vi.stubGlobal('fetch', vi.fn(async () => new Response('example provider error body', { status: 400 })));
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
    try {
      await expect(ClaudeNotesGenerator.fromApiKey('test-key').generate(REQ)).rejects.toMatchObject({
        code: 'NOTES_FAILED',
        message: expect.stringContaining('HTTP 400'),
      });
      expect(debug).not.toHaveBeenCalled();
    } finally {
      debug.mockRestore();
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});
