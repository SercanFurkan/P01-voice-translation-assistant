import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import type { MeetingNotes } from '@p01/shared';
import { ClaudeNotesTranslator } from '../src/notes/claude-notes-translator';
import type { NotesTranslatorClient } from '../src/notes/claude-notes-translator';
import { flattenNotes, rebuildNotes } from '../src/notes/flatten';
import { createFakeCreateClient } from './helpers/fake-notes-client';
import type { FakeNotesAttempt } from './helpers/fake-notes-client';

const SOURCE: MeetingNotes = {
  sessionId: 's1',
  kind: 'final',
  language: 'tr',
  origin: 'generated',
  translatedFrom: null,
  title: 'Lansman planı',
  overview: 'Ekip lansmanı görüştü.',
  keyPoints: [
    { text: 'Geri bildirim olumlu', sourceSegmentIds: ['a', 'b'] },
    { text: 'Dışa aktarma isteniyor', sourceSegmentIds: [] },
  ],
  decisions: [{ text: 'Tarih 15 Aralık', sourceSegmentIds: ['c'] }],
  actionItems: [
    { owner: 'Ayşe', task: 'Fiyat taslağı', due: '2026-11-27', sourceSegmentIds: ['d'] },
    { owner: null, task: 'Hukuka sor', due: 'gelecek hafta', sourceSegmentIds: [] },
    { owner: 'Hukuk ekibi', task: 'Sözleşmeyi incele', due: null, sourceSegmentIds: ['e'] },
  ],
  openQuestions: [{ text: 'Avrupa aynı gün mü?', sourceSegmentIds: ['f'] }],
  coveredSegmentCount: 42,
  generatedAt: '2026-11-20T14:45:00.000Z',
  model: 'opus',
};

/** Fake model: "translates" every sent item by prefixing "EN:". */
function echo(drop: (k: string) => boolean = () => false): string {
  const items = flattenNotes(SOURCE)
    .filter((i) => !drop(i.k))
    .map((i) => ({ k: i.k, t: `EN:${i.t}` }));
  return JSON.stringify({ items });
}

function make(script: FakeNotesAttempt[], options: Partial<ConstructorParameters<typeof ClaudeNotesTranslator>[0]> = {}) {
  const { client, calls } = createFakeCreateClient(script);
  const translator = new ClaudeNotesTranslator({
    client: client as unknown as NotesTranslatorClient,
    timeoutMs: 200,
    retryBackoffMs: 5,
    secrets: ['sk-secret-key'],
    ...options,
  });
  return { translator, calls };
}

describe('flatten / rebuild', () => {
  it('flattens in the documented key scheme; owner only if non-null; ISO due and null due skipped', () => {
    expect(flattenNotes(SOURCE)).toEqual([
      { k: 'title', t: 'Lansman planı' },
      { k: 'overview', t: 'Ekip lansmanı görüştü.' },
      { k: 'kp.0', t: 'Geri bildirim olumlu' },
      { k: 'kp.1', t: 'Dışa aktarma isteniyor' },
      { k: 'dec.0', t: 'Tarih 15 Aralık' },
      { k: 'ai.0.task', t: 'Fiyat taslağı' },
      { k: 'ai.0.owner', t: 'Ayşe' },
      { k: 'ai.1.task', t: 'Hukuka sor' },
      { k: 'ai.1.due', t: 'gelecek hafta' },
      { k: 'ai.2.task', t: 'Sözleşmeyi incele' },
      { k: 'ai.2.owner', t: 'Hukuk ekibi' },
      { k: 'oq.0', t: 'Avrupa aynı gün mü?' },
    ]);
  });

  it('skips empty strings (e.g. empty overview)', () => {
    expect(flattenNotes({ ...SOURCE, overview: '' }).some((i) => i.k === 'overview')).toBe(false);
  });

  it('round-trips: rebuilding from the identity translation reproduces the source structure', () => {
    const r = rebuildNotes(SOURCE, flattenNotes(SOURCE));
    expect(r.missing).toBe(0);
    expect(r.notes).toEqual({
      title: SOURCE.title,
      overview: SOURCE.overview,
      keyPoints: SOURCE.keyPoints,
      decisions: SOURCE.decisions,
      actionItems: SOURCE.actionItems,
      openQuestions: SOURCE.openQuestions,
    });
  });

  it('missing, empty, unknown and duplicate keys: source text kept / first wins / unknown ignored', () => {
    const r = rebuildNotes(SOURCE, [
      { k: 'title', t: 'Launch plan' },
      { k: 'title', t: 'IGNORED duplicate' },
      { k: 'overview', t: '   ' },
      { k: 'kp.0', t: 5 },
      { k: 'zzz.9', t: 'unknown' },
      { k: 'ai.0.owner', t: 'Ayse' },
    ]);
    expect(r.notes.title).toBe('Launch plan');
    expect(r.notes.overview).toBe(SOURCE.overview);
    expect(r.notes.keyPoints[0]?.text).toBe(SOURCE.keyPoints[0]?.text);
    expect(r.notes.actionItems[0]?.owner).toBe('Ayse');
    expect(r.notes.actionItems[0]?.due).toBe('2026-11-27');
    expect(r.missing).toBe(r.sent - 2);
  });
});

describe('ClaudeNotesTranslator request', () => {
  it('sends Haiku body with the flattened items, thinking disabled, effort medium, source->target names', async () => {
    const { translator, calls } = make([{ text: echo() }], { model: 'haiku-x' });
    await translator.translateNotes({ notes: SOURCE, targetLanguage: 'en' });
    const body = calls[0]?.body as Record<string, any>;
    expect(body.model).toBe('haiku-x');
    expect(body.max_tokens).toBe(4000);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.output_config.effort).toBe('medium');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body.system).toContain('from Turkish to English');
    const sent = JSON.parse(body.messages[0].content);
    expect(sent.items).toEqual(flattenNotes(SOURCE));
    const text = JSON.stringify(sent);
    expect(text).not.toContain('2026-11-27'); // ISO due never sent
    expect(text).not.toContain('"a"'); // no segment ids
  });
});

describe('ClaudeNotesTranslator result', () => {
  it('rebuilds translated notes from the source structure', async () => {
    const usages: unknown[] = [];
    const { translator } = make([{ text: echo(), usage: { input_tokens: 400, output_tokens: 200 }, model: 'haiku-real' }]);
    const n = await translator.translateNotes({ notes: SOURCE, targetLanguage: 'en' }, { onUsage: (u) => usages.push(u) });
    expect(n).toMatchObject({
      sessionId: 's1',
      kind: 'final',
      language: 'en',
      origin: 'translated',
      translatedFrom: 'tr',
      title: 'EN:Lansman planı',
      overview: 'EN:Ekip lansmanı görüştü.',
      coveredSegmentCount: 42,
      generatedAt: SOURCE.generatedAt,
      model: 'haiku-real',
    });
    expect(n.keyPoints).toEqual([
      { text: 'EN:Geri bildirim olumlu', sourceSegmentIds: ['a', 'b'] },
      { text: 'EN:Dışa aktarma isteniyor', sourceSegmentIds: [] },
    ]);
    expect(n.actionItems).toEqual([
      { owner: 'EN:Ayşe', task: 'EN:Fiyat taslağı', due: '2026-11-27', sourceSegmentIds: ['d'] },
      { owner: null, task: 'EN:Hukuka sor', due: 'EN:gelecek hafta', sourceSegmentIds: [] },
      { owner: 'EN:Hukuk ekibi', task: 'EN:Sözleşmeyi incele', due: null, sourceSegmentIds: ['e'] },
    ]);
    expect(usages).toEqual([{ inputTokens: 400, outputTokens: 200 }]);
  });

  it('keeps the source text for a few missing keys (<= 20%)', async () => {
    const { translator } = make([{ text: echo((k) => k === 'oq.0') }]);
    const n = await translator.translateNotes({ notes: SOURCE, targetLanguage: 'en' });
    expect(n.openQuestions[0]?.text).toBe('Avrupa aynı gün mü?');
    expect(n.title).toBe('EN:Lansman planı');
  });

  it('exactly 20% missing is accepted, more is NOTES_TRANSLATION_FAILED (retryable, retried once)', async () => {
    const keys = flattenNotes(SOURCE).map((i) => i.k); // 12 keys
    const dropN = (n: number) => {
      const drop = new Set(keys.slice(0, n));
      return echo((k) => drop.has(k));
    };
    const ok = make([{ text: dropN(2) }]); // 2/12 = 16.7%
    await expect(ok.translator.translateNotes({ notes: SOURCE, targetLanguage: 'en' })).resolves.toBeDefined();
    const bad = make([{ text: dropN(3) }]); // 25%
    await expect(bad.translator.translateNotes({ notes: SOURCE, targetLanguage: 'en' })).rejects.toMatchObject({
      code: 'NOTES_TRANSLATION_FAILED',
      retryable: true,
    });
    expect(bad.calls).toHaveLength(2);
  });

  it('retry recovers from an incomplete first answer', async () => {
    const { translator, calls } = make([{ text: '{"items":[]}' }, { text: echo() }]);
    await expect(translator.translateNotes({ notes: SOURCE, targetLanguage: 'en' })).resolves.toMatchObject({ language: 'en' });
    expect(calls).toHaveLength(2);
  });

  it('notes with nothing to translate need no API call', async () => {
    const { translator, calls } = make([{ text: '{}' }]);
    const empty: MeetingNotes = { ...SOURCE, title: '', overview: '', keyPoints: [], decisions: [], actionItems: [], openQuestions: [] };
    const n = await translator.translateNotes({ notes: empty, targetLanguage: 'en' });
    expect(calls).toHaveLength(0);
    expect(n).toMatchObject({ origin: 'translated', language: 'en', translatedFrom: 'tr' });
  });
});

describe('ClaudeNotesTranslator failures', () => {
  const req = { notes: SOURCE, targetLanguage: 'en' } as const;

  it('refusal -> NOTES_REFUSED, not retried', async () => {
    const { translator, calls } = make([{ stop_reason: 'refusal' }]);
    await expect(translator.translateNotes(req)).rejects.toMatchObject({ code: 'NOTES_REFUSED', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('max_tokens -> non-retryable NOTES_TRANSLATION_FAILED', async () => {
    const { translator, calls } = make([{ stop_reason: 'max_tokens', text: echo() }]);
    await expect(translator.translateNotes(req)).rejects.toMatchObject({ code: 'NOTES_TRANSLATION_FAILED', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('garbage output -> retryable NOTES_TRANSLATION_FAILED after one retry', async () => {
    const { translator, calls } = make([{ text: 'nope' }]);
    await expect(translator.translateNotes(req)).rejects.toMatchObject({ code: 'NOTES_TRANSLATION_FAILED', retryable: true });
    expect(calls).toHaveLength(2);
  });

  it('5xx is retried once; success on the second try', async () => {
    const e = new Anthropic.InternalServerError(500, { type: 'error' } as never, 'boom', new Headers());
    const { translator, calls } = make([{ error: e }, { text: echo() }]);
    await expect(translator.translateNotes(req)).resolves.toBeDefined();
    expect(calls).toHaveLength(2);
  });

  it('401 -> LLM_AUTH_FAILED without retry and without the key', async () => {
    const e = new Anthropic.AuthenticationError(401, { type: 'error' } as never, 'bad sk-secret-key', new Headers());
    const { translator, calls } = make([{ error: e }]);
    const err = (await translator.translateNotes(req).catch((x: unknown) => x)) as Error;
    expect(err).toMatchObject({ code: 'LLM_AUTH_FAILED', retryable: false });
    expect(err.message).not.toContain('sk-secret-key');
    expect(calls).toHaveLength(1);
  });

  it('timeout -> NOTES_TIMEOUT, not retried', async () => {
    const { translator, calls } = make([{ hang: true }], { timeoutMs: 30 });
    await expect(translator.translateNotes(req)).rejects.toMatchObject({ code: 'NOTES_TIMEOUT' });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.signal?.aborted).toBe(true);
  });

  it('abort -> NOTES_TRANSLATION_FAILED non-retryable; pre-aborted makes no call', async () => {
    const { translator, calls } = make([{ hang: true }], { timeoutMs: 5000 });
    const c = new AbortController();
    const p = translator.translateNotes(req, { signal: c.signal });
    setTimeout(() => c.abort(), 10);
    await expect(p).rejects.toMatchObject({ code: 'NOTES_TRANSLATION_FAILED', retryable: false });
    const pre = new AbortController();
    pre.abort();
    await expect(translator.translateNotes(req, { signal: pre.signal })).rejects.toMatchObject({
      code: 'NOTES_TRANSLATION_FAILED',
    });
    expect(calls).toHaveLength(1);
  });

  it('toJSON never exposes the key', () => {
    expect(JSON.stringify(ClaudeNotesTranslator.fromApiKey('sk-secret-key'))).not.toContain('sk-secret-key');
  });
});
