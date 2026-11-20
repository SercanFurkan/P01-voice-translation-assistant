import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it, vi } from 'vitest';
import type { SessionConfig, SummaryRequest, TranscriptSegment } from '@p01/shared';
import { ClaudeSummarizer, FALLBACK_BETA, SUMMARY_MAX_TOKENS } from '../src/summary/claude-summarizer';
import type { SummarizerClient, SummaryMessageLike, SummaryRequestBody } from '../src/summary/claude-summarizer';
import { SUMMARY_JSON_SCHEMA, parseJsonLoose, validateSummaryBody } from '../src/summary/schema';
import { buildSummarySystemPrompt, buildSummaryUserMessage, formatTimestamp } from '../src/summary/prompt';
import { isProviderError } from '../src/errors';

const CONFIG: SessionConfig = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  summaryLanguage: 'en',
  audioSources: ['mic', 'tab'],
  translatePartials: false,
};

function seg(i: number, text: string, language: 'tr' | 'en', translated?: string): TranscriptSegment {
  return {
    id: `seg-${String(i).padStart(6, '0')}`,
    index: i - 1,
    text,
    language,
    startMs: (i - 1) * 4000 + 5000,
    endMs: (i - 1) * 4000 + 8000,
    source: 'mixed',
    translation: translated
      ? { status: 'done', language: language === 'tr' ? 'en' : 'tr', text: translated }
      : { status: 'skipped', language: 'en', text: null },
    finalizedAt: '2026-11-20T10:00:00.000Z',
  };
}

const SEGMENTS = [
  seg(1, 'Merhaba herkese günaydın.', 'tr', 'Hello everyone, good morning.'),
  seg(2, 'We decided to ship on Friday.', 'en'),
  seg(3, 'Ahmet cuma gününe kadar dokümantasyonu güncelleyecek.', 'tr', 'Ahmet will update the docs by Friday.'),
];

const REQUEST: SummaryRequest = {
  sessionId: 'sess-42',
  language: 'en',
  config: CONFIG,
  segments: SEGMENTS,
  startedAt: '2026-11-20T10:00:00.000Z',
  endedAt: '2026-11-20T10:30:00.000Z',
};

const GOOD_JSON = {
  title: 'Release planning',
  overview: 'The team agreed to ship on Friday. Ahmet updates the docs.',
  keyPoints: ['Ship on Friday'],
  decisions: [{ text: 'Ship the release on Friday', sourceSegmentIds: ['seg-000002'] }],
  actionItems: [{ owner: 'Ahmet', task: 'Update the documentation', due: 'Friday', sourceSegmentIds: ['seg-000003'] }],
};

interface Step {
  message?: Partial<SummaryMessageLike>;
  text?: string;
  error?: unknown;
  hang?: boolean;
}

function make(steps: Step[], opts: Partial<ConstructorParameters<typeof ClaudeSummarizer>[0]> = {}) {
  const bodies: SummaryRequestBody[] = [];
  const signals: Array<AbortSignal | undefined> = [];
  const aborted: boolean[] = [];
  let i = 0;
  const client: SummarizerClient = {
    beta: {
      messages: {
        stream(body, options) {
          const step = steps[Math.min(i, steps.length - 1)] ?? {};
          const idx = aborted.push(false) - 1;
          i++;
          bodies.push(body);
          signals.push(options?.signal);
          return {
            abort() {
              aborted[idx] = true;
            },
            async finalMessage() {
              if (step.hang) {
                await new Promise<never>((_, reject) => {
                  options?.signal?.addEventListener('abort', () => reject(new Error('fake aborted')), { once: true });
                });
              }
              if (step.error !== undefined) throw step.error;
              return {
                content: [{ type: 'text', text: step.text ?? JSON.stringify(GOOD_JSON) }],
                stop_reason: 'end_turn',
                ...step.message,
              } as SummaryMessageLike;
            },
          };
        },
      },
    },
  };
  const summarizer = new ClaudeSummarizer({ client, retryBackoffMs: 5, timeoutMs: 200, secrets: ['sk-secret'], ...opts });
  return { summarizer, bodies, signals, aborted };
}

const apiErr = (Cls: unknown, status: number, headers: Record<string, string> = {}) =>
  new (Cls as new (s: number, e: object, m: string, h: Headers) => Error)(status, {}, `boom ${status}`, new Headers(headers));

it('keeps the summary SDK silent when ANTHROPIC_LOG is debug', async () => {
  vi.stubEnv('ANTHROPIC_LOG', 'debug');
  vi.stubGlobal('fetch', vi.fn(async () => new Response('example provider error body', { status: 400 })));
  const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);
  try {
    await expect(ClaudeSummarizer.fromApiKey('test-key').summarize(REQUEST)).rejects.toMatchObject({
      code: 'SUMMARY_FAILED',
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
  it('uses effort + JSON schema output, the fallback beta, no thinking/tool_choice/prefill, and streams', async () => {
    const { summarizer, bodies } = make([{}], { model: 'claude-opus-5-5', effort: 'high' });
    await summarizer.summarize(REQUEST);
    const b = bodies[0]!;
    expect(b.model).toBe('claude-opus-5-5');
    expect(b.betas).toEqual([FALLBACK_BETA]);
    expect(FALLBACK_BETA).toBe('server-side-fallback-2026-07-01');
    expect(b.fallbacks).toBe('default');
    expect(b.output_config.effort).toBe('high');
    expect(b.output_config.format).toEqual({ type: 'json_schema', schema: SUMMARY_JSON_SCHEMA });
    expect(b.max_tokens).toBe(SUMMARY_MAX_TOKENS);
    expect('thinking' in b).toBe(false);
    expect('tool_choice' in b).toBe(false);
    expect('output_format' in b).toBe(false);
    expect('temperature' in b).toBe(false);
    expect(b.messages).toHaveLength(1);
    expect(b.messages[0]?.role).toBe('user');
  });

  it('defaults: claude-opus-5-5, effort medium', async () => {
    const { summarizer, bodies } = make([{}]);
    expect(summarizer.model).toBe('claude-opus-5-5');
    await summarizer.summarize(REQUEST);
    expect(bodies[0]?.output_config.effort).toBe('medium');
  });

  it('schema: strict objects, all properties required, nullable owner/due', () => {
    const s = SUMMARY_JSON_SCHEMA;
    expect(s.additionalProperties).toBe(false);
    expect([...s.required].sort()).toEqual(['actionItems', 'decisions', 'keyPoints', 'overview', 'title']);
    for (const item of [s.properties.decisions.items, s.properties.actionItems.items]) {
      expect(item.additionalProperties).toBe(false);
      expect([...item.required].sort()).toEqual(Object.keys(item.properties).sort());
    }
    expect(s.properties.actionItems.items.properties.owner.type).toEqual(['string', 'null']);
    expect(s.properties.actionItems.items.properties.due.type).toEqual(['string', 'null']);
    // contains no server-filled fields
    for (const k of ['sessionId', 'generatedAt', 'model', 'language']) expect(k in s.properties).toBe(false);
  });

  it('prompt: requested language, transcript with ids, timestamps, languages and translations', () => {
    expect(buildSummarySystemPrompt('tr')).toContain('in Turkish');
    const user = buildSummaryUserMessage(REQUEST);
    expect(user).toContain('Meeting date: 2026-11-20');
    expect(user).toContain('Write the summary in: English');
    expect(user).toContain('[seg-000001] [00:00:05] (tr) Merhaba herkese günaydın.');
    expect(user).toContain('    -> (en) Hello everyone, good morning.');
    expect(user).toContain('[seg-000002] [00:00:09] (en) We decided to ship on Friday.');
    expect(user.indexOf('<transcript>')).toBeLessThan(user.indexOf('</transcript>'));
    // skipped translation adds no line
    expect(user.split('\n').filter((l) => l.startsWith('    ->'))).toHaveLength(2);
  });

  it('formatTimestamp', () => {
    expect(formatTimestamp(0)).toBe('00:00:00');
    expect(formatTimestamp(3_725_900)).toBe('01:02:05');
    expect(formatTimestamp(-5)).toBe('00:00:00');
  });
});

describe('result', () => {
  it('fills server fields and keeps content + sourceSegmentIds', async () => {
    const { summarizer } = make([{}]);
    const before = Date.now();
    const s = await summarizer.summarize(REQUEST);
    expect(s).toMatchObject({
      sessionId: 'sess-42',
      language: 'en',
      title: 'Release planning',
      keyPoints: ['Ship on Friday'],
      model: 'claude-opus-5-5',
    });
    expect(s.decisions).toEqual([{ text: 'Ship the release on Friday', sourceSegmentIds: ['seg-000002'] }]);
    expect(s.actionItems).toEqual([
      { owner: 'Ahmet', task: 'Update the documentation', due: 'Friday', sourceSegmentIds: ['seg-000003'] },
    ]);
    expect(Date.parse(s.generatedAt)).toBeGreaterThanOrEqual(before);
  });

  it('reports the model that actually answered (refusal fallback)', async () => {
    const { summarizer } = make([{ message: { model: 'claude-fallback-x' } }]);
    expect((await summarizer.summarize(REQUEST)).model).toBe('claude-fallback-x');
  });

  it('ignores thinking/fallback blocks and joins text blocks', async () => {
    const json = JSON.stringify(GOOD_JSON);
    const { summarizer } = make([
      { message: { content: [{ type: 'thinking' }, { type: 'fallback' }, { type: 'text', text: json.slice(0, 20) }, { type: 'text', text: json.slice(20) }] } },
    ]);
    expect((await summarizer.summarize(REQUEST)).title).toBe('Release planning');
  });

  it('tolerates a fenced JSON answer', async () => {
    const { summarizer } = make([{ text: '```json\n' + JSON.stringify(GOOD_JSON) + '\n```' }]);
    expect((await summarizer.summarize(REQUEST)).title).toBe('Release planning');
  });
});

describe('validation: invalid items are dropped, not fatal', () => {
  const known = new Set(['seg-000001', 'seg-000002']);

  it('drops bad decisions / action items, unknown segment ids and duplicates; nulls empty owner/due', () => {
    const body = validateSummaryBody(
      {
        title: '  Plan  ',
        overview: 'Overview',
        keyPoints: ['ok', '', 5, '  spaced  '],
        decisions: [
          { text: 'Keep', sourceSegmentIds: ['seg-000001', 'seg-999999', 'seg-000001', 7] },
          { text: '', sourceSegmentIds: [] },
          'nonsense',
          { sourceSegmentIds: ['seg-000001'] },
        ],
        actionItems: [
          { owner: '', task: 'Do it', due: '  ', sourceSegmentIds: 'seg-000001' },
          { owner: 'Ayşe', task: '', due: null, sourceSegmentIds: [] },
          { owner: 42, task: 'Typed wrong owner', due: 3, sourceSegmentIds: ['seg-000002'] },
          null,
        ],
      },
      known,
    );
    expect(body).toEqual({
      title: 'Plan',
      overview: 'Overview',
      keyPoints: ['ok', 'spaced'],
      decisions: [{ text: 'Keep', sourceSegmentIds: ['seg-000001'] }],
      actionItems: [
        { owner: null, task: 'Do it', due: null, sourceSegmentIds: [] },
        { owner: null, task: 'Typed wrong owner', due: null, sourceSegmentIds: ['seg-000002'] },
      ],
    });
  });

  it('missing arrays become empty; missing title falls back; both title+overview missing -> null', () => {
    expect(validateSummaryBody({ overview: 'Only overview' }, known)).toEqual({
      title: 'Meeting summary',
      overview: 'Only overview',
      keyPoints: [],
      decisions: [],
      actionItems: [],
    });
    expect(validateSummaryBody({ title: 'T' }, known)?.overview).toBe('');
    expect(validateSummaryBody({ keyPoints: ['x'] }, known)).toBeNull();
    expect(validateSummaryBody('str', known)).toBeNull();
    expect(validateSummaryBody([], known)).toBeNull();
    expect(validateSummaryBody(null, known)).toBeNull();
  });

  it('end to end: a messy answer still produces a valid summary', async () => {
    const messy = { ...GOOD_JSON, decisions: [...GOOD_JSON.decisions, { text: '', sourceSegmentIds: [] }], actionItems: [{ task: '' }, ...GOOD_JSON.actionItems] };
    const { summarizer } = make([{ text: JSON.stringify(messy) }]);
    const s = await summarizer.summarize(REQUEST);
    expect(s.decisions).toHaveLength(1);
    expect(s.actionItems).toHaveLength(1);
  });

  it('parseJsonLoose: plain, fenced, surrounded by prose, garbage', () => {
    expect(parseJsonLoose('{"a":1}')).toEqual({ a: 1 });
    expect(parseJsonLoose('```\n{"a":2}\n```')).toEqual({ a: 2 });
    expect(parseJsonLoose('Here you go: {"a":3} Enjoy')).toEqual({ a: 3 });
    expect(parseJsonLoose('no json here')).toBeUndefined();
    expect(parseJsonLoose('{"a":')).toBeUndefined();
  });
});

describe('stop_reason and unusable output', () => {
  it('refusal -> SUMMARY_REFUSED, non-retryable, not retried, checked before parsing', async () => {
    const { summarizer, bodies } = make([{ message: { stop_reason: 'refusal' }, text: JSON.stringify(GOOD_JSON) }]);
    const err = await summarizer.summarize(REQUEST).catch((e) => e);
    expect(isProviderError(err)).toBe(true);
    expect(err).toMatchObject({ code: 'SUMMARY_REFUSED', retryable: false });
    expect(bodies).toHaveLength(1);
  });

  it('max_tokens -> SUMMARY_FAILED (truncated JSON is never parsed), not retried', async () => {
    const { summarizer, bodies } = make([{ message: { stop_reason: 'max_tokens' }, text: '{"title":"cut' }]);
    await expect(summarizer.summarize(REQUEST)).rejects.toMatchObject({ code: 'SUMMARY_FAILED', retryable: false });
    expect(bodies).toHaveLength(1);
  });

  it('pause_turn / null stop_reason -> retryable SUMMARY_FAILED (retried once)', async () => {
    const { summarizer, bodies } = make([{ message: { stop_reason: 'pause_turn' } }, { message: { stop_reason: null } }]);
    await expect(summarizer.summarize(REQUEST)).rejects.toMatchObject({ code: 'SUMMARY_FAILED', retryable: true });
    expect(bodies).toHaveLength(2);
  });

  it('unusable JSON -> retried once, then SUMMARY_FAILED (retryable); a good second answer wins', async () => {
    const bad = make([{ text: 'I cannot do that' }]);
    await expect(bad.summarizer.summarize(REQUEST)).rejects.toMatchObject({ code: 'SUMMARY_FAILED', retryable: true });
    expect(bad.bodies).toHaveLength(2);

    const recovering = make([{ text: 'oops' }, {}]);
    expect((await recovering.summarizer.summarize(REQUEST)).title).toBe('Release planning');
    expect(recovering.bodies).toHaveLength(2);
  });
});

describe('empty transcript', () => {
  it('TRANSCRIPT_EMPTY without calling the API (no segments, or only blank ones)', async () => {
    const { summarizer, bodies } = make([{}]);
    await expect(summarizer.summarize({ ...REQUEST, segments: [] })).rejects.toMatchObject({
      code: 'TRANSCRIPT_EMPTY',
      retryable: false,
    });
    await expect(
      summarizer.summarize({ ...REQUEST, segments: [{ ...SEGMENTS[0]!, text: '   ' }] }),
    ).rejects.toMatchObject({ code: 'TRANSCRIPT_EMPTY' });
    expect(bodies).toHaveLength(0);
  });
});

describe('API errors, retry and timeout', () => {
  it('401 -> LLM_AUTH_FAILED, not retried, key not leaked', async () => {
    const { summarizer, bodies } = make([{ error: apiErr(Anthropic.AuthenticationError, 401) }]);
    const err = await summarizer.summarize(REQUEST).catch((e) => e);
    expect(err).toMatchObject({ code: 'LLM_AUTH_FAILED', retryable: false });
    expect(err.message).not.toContain('sk-secret');
    expect(bodies).toHaveLength(1);
  });

  it('429 is retried once (honouring a short retry-after); success on retry', async () => {
    const { summarizer, bodies } = make([{ error: apiErr(Anthropic.RateLimitError, 429, { 'retry-after': '0' }) }, {}]);
    expect((await summarizer.summarize(REQUEST)).title).toBe('Release planning');
    expect(bodies).toHaveLength(2);
  });

  it('persistent 529 -> retryable SUMMARY_FAILED with retryAfterMs, two attempts', async () => {
    const e = apiErr(Anthropic.OverloadedError, 529, { 'retry-after-ms': '10' });
    const { summarizer, bodies } = make([{ error: e }]);
    await expect(summarizer.summarize(REQUEST)).rejects.toMatchObject({ code: 'SUMMARY_FAILED', retryable: true, retryAfterMs: 10 });
    expect(bodies).toHaveLength(2);
  });

  it('retry-after above 5 s is not waited for', async () => {
    const { summarizer, bodies } = make([{ error: apiErr(Anthropic.RateLimitError, 429, { 'retry-after': '60' }) }]);
    await expect(summarizer.summarize(REQUEST)).rejects.toMatchObject({ code: 'SUMMARY_FAILED', retryAfterMs: 60000 });
    expect(bodies).toHaveLength(1);
  });

  it('400 -> SUMMARY_FAILED non-retryable; 500 -> retried once', async () => {
    const a = make([{ error: apiErr(Anthropic.BadRequestError, 400) }]);
    await expect(a.summarizer.summarize(REQUEST)).rejects.toMatchObject({ code: 'SUMMARY_FAILED', retryable: false });
    expect(a.bodies).toHaveLength(1);
    const b = make([{ error: apiErr(Anthropic.InternalServerError, 500) }]);
    await expect(b.summarizer.summarize(REQUEST)).rejects.toMatchObject({ code: 'SUMMARY_FAILED', retryable: true });
    expect(b.bodies).toHaveLength(2);
  });

  it('timeout -> SUMMARY_TIMEOUT (retryable for the user) but NOT retried automatically; stream aborted', async () => {
    const { summarizer, bodies, aborted, signals } = make([{ hang: true }, {}], { timeoutMs: 40 });
    const err = await summarizer.summarize(REQUEST).catch((e) => e);
    expect(err).toMatchObject({ code: 'SUMMARY_TIMEOUT', retryable: true });
    expect(bodies).toHaveLength(1);
    expect(aborted[0]).toBe(true);
    expect(signals[0]?.aborted).toBe(true);
  });

  it('caller abort before / during the call -> non-retryable SUMMARY_FAILED "Summary aborted"', async () => {
    const pre = make([{}]);
    const c1 = new AbortController();
    c1.abort();
    await expect(pre.summarizer.summarize(REQUEST, { signal: c1.signal })).rejects.toMatchObject({
      code: 'SUMMARY_FAILED',
      retryable: false,
      message: 'Summary aborted',
    });
    expect(pre.bodies).toHaveLength(0);

    const mid = make([{ hang: true }], { timeoutMs: 5000 });
    const c2 = new AbortController();
    const p = mid.summarizer.summarize(REQUEST, { signal: c2.signal });
    setTimeout(() => c2.abort(), 20);
    await expect(p).rejects.toMatchObject({ message: 'Summary aborted', retryable: false });
    expect(mid.bodies).toHaveLength(1);
    expect(mid.aborted[0]).toBe(true);
  });

  it('unknown thrown values -> SUMMARY_FAILED with scrubbed message', async () => {
    const { summarizer } = make([{ error: new Error('weird sk-secret failure') }]);
    const err = await summarizer.summarize(REQUEST).catch((e) => e);
    expect(err).toMatchObject({ code: 'SUMMARY_FAILED', retryable: false });
    expect(err.message).not.toContain('sk-secret');
  });
});

describe('ClaudeSummarizer.fromApiKey', () => {
  it('constructs without network and never serializes the key', () => {
    const s = ClaudeSummarizer.fromApiKey('sk-secret', { model: 'm', effort: 'low' });
    expect(s.model).toBe('m');
    expect(JSON.stringify(s)).not.toContain('sk-secret');
  });
});
