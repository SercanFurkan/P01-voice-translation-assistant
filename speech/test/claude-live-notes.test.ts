import Anthropic from '@anthropic-ai/sdk';
import { describe, expect, it } from 'vitest';
import type { LiveNotesRequest, MeetingNotes, TranscriptSegment } from '@p01/shared';
import { ClaudeLiveNotesUpdater } from '../src/notes/claude-live-notes';
import type { LiveNotesClient } from '../src/notes/claude-live-notes';
import { createFakeCreateClient } from './helpers/fake-notes-client';
import type { FakeNotesAttempt } from './helpers/fake-notes-client';

function seg(index: number, text = `line ${index}`): TranscriptSegment {
  return {
    id: `seg-${index}`,
    index,
    text,
    language: index % 2 === 0 ? 'tr' : 'en',
    startMs: index * 1000,
    endMs: index * 1000 + 900,
    source: 'mixed',
    translation: { language: 'en', text: 'SECRET-TRANSLATION', status: 'done' } as TranscriptSegment['translation'],
    finalizedAt: '2026-11-20T10:00:00.000Z',
  };
}

const CONFIG: LiveNotesRequest['config'] = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  notesLanguages: ['tr'],
  audioSources: ['mic'],
  translatePartials: false,
  liveNotes: true,
};

function req(segments: TranscriptSegment[], previous: MeetingNotes | null = null): LiveNotesRequest {
  return { sessionId: 's1', language: 'tr', config: CONFIG, segments, previous, startedAt: '2026-11-20T14:03:00.000Z' };
}

function prevNotes(covered: number): MeetingNotes {
  return {
    sessionId: 's1',
    kind: 'live',
    language: 'tr',
    origin: 'generated',
    translatedFrom: null,
    title: 'Eski',
    overview: 'Eski özet',
    keyPoints: [{ text: 'kp', sourceSegmentIds: ['seg-1', 'seg-0', 'gone'] }],
    decisions: [{ text: 'dec', sourceSegmentIds: ['seg-2'] }],
    actionItems: [{ owner: 'Ayşe', task: 'iş', due: null, sourceSegmentIds: ['seg-3'] }],
    openQuestions: [{ text: 'soru', sourceSegmentIds: [] }],
    coveredSegmentCount: covered,
    generatedAt: '2026-11-20T14:10:00.000Z',
    model: 'm',
  };
}

const GOOD = JSON.stringify({
  title: 'Canlı',
  overview: 'Taslak.',
  keyPoints: [{ text: 'yeni', src: [5] }],
  decisions: [],
  actionItems: [],
  openQuestions: [],
});

function make(script: FakeNotesAttempt[], options: Partial<ConstructorParameters<typeof ClaudeLiveNotesUpdater>[0]> = {}) {
  const { client, calls } = createFakeCreateClient(script);
  const updater = new ClaudeLiveNotesUpdater({
    client: client as unknown as LiveNotesClient,
    timeoutMs: 200,
    secrets: ['sk-secret-key'],
    ...options,
  });
  return { updater, calls };
}

describe('ClaudeLiveNotesUpdater request', () => {
  it('sends Haiku body: thinking disabled, effort medium, json_schema, max_tokens 2500', async () => {
    const { updater, calls } = make([{ text: GOOD }], { model: 'haiku-x' });
    await updater.update(req([seg(0), seg(1)]));
    const body = calls[0]?.body as Record<string, any>;
    expect(body.model).toBe('haiku-x');
    expect(body.max_tokens).toBe(2500);
    expect(body.thinking).toEqual({ type: 'disabled' });
    expect(body.output_config.effort).toBe('medium');
    expect(body.output_config.format.type).toBe('json_schema');
    expect(body).not.toHaveProperty('betas');
    expect(body.system).toContain('Write every field in Turkish');
    expect(body.system).toContain('at most 8 keyPoints');
  });

  it('first update: empty current_notes, no context, all lines new, originals only', async () => {
    const { updater, calls } = make([{ text: GOOD }]);
    await updater.update(req([seg(0), seg(1), seg(2, '  ')]));
    const msg = (calls[0]?.body as any).messages[0].content as string;
    expect(msg).toBe(
      [
        'Meeting date: 2026-11-20',
        'Languages spoken: Turkish, English',
        'Write the notes in: Turkish',
        '<current_notes>',
        '{}',
        '</current_notes>',
        '<context>',
        '</context>',
        '<new_lines>',
        '[0] (tr) line 0',
        '[1] (en) line 1',
        '</new_lines>',
      ].join('\n'),
    );
    expect(msg).not.toContain('SECRET-TRANSLATION');
  });

  it('sends only previous notes (refs as indices) + <=3 context lines + the uncovered tail', async () => {
    const segs = Array.from({ length: 10 }, (_, i) => seg(i));
    const { updater, calls } = make([{ text: GOOD }]);
    await updater.update(req(segs, prevNotes(6)));
    const msg = (calls[0]?.body as any).messages[0].content as string;
    const current = JSON.parse(msg.split('<current_notes>\n')[1]!.split('\n</current_notes>')[0]!);
    expect(current.keyPoints).toEqual([{ text: 'kp', src: [0, 1] }]);
    expect(current.actionItems).toEqual([{ owner: 'Ayşe', task: 'iş', due: null, src: [3] }]);
    expect(current.decisions[0].src).toEqual([2]);
    expect(JSON.stringify(current)).not.toContain('seg-');
    const context = msg.split('<context>\n')[1]!.split('\n</context>')[0]!;
    expect(context).toBe(['[3] (en) line 3', '[4] (tr) line 4', '[5] (en) line 5'].join('\n'));
    const fresh = msg.split('<new_lines>\n')[1]!.split('\n</new_lines>')[0]!.split('\n');
    expect(fresh).toEqual(['[6] (tr) line 6', '[7] (en) line 7', '[8] (tr) line 8', '[9] (en) line 9']);
    expect(msg).not.toContain('line 0');
  });

  it('caps new lines at the last 300 uncovered segments', async () => {
    const segs = Array.from({ length: 450 }, (_, i) => seg(i));
    const { updater, calls } = make([{ text: GOOD }]);
    const out = await updater.update(req(segs, null));
    const msg = (calls[0]?.body as any).messages[0].content as string;
    const fresh = msg.split('<new_lines>\n')[1]!.split('\n</new_lines>')[0]!.split('\n');
    expect(fresh).toHaveLength(300);
    expect(fresh[0]).toBe('[150] (tr) line 150');
    expect(fresh[299]).toBe('[449] (en) line 449');
    const context = msg.split('<context>\n')[1]!.split('\n</context>')[0]!.split('\n');
    expect(context).toEqual(['[147] (en) line 147', '[148] (tr) line 148', '[149] (en) line 149']);
    expect(out.coveredSegmentCount).toBe(450);
  });
});

describe('ClaudeLiveNotesUpdater result', () => {
  it('returns a live/generated draft with coveredSegmentCount = segments.length and live caps', async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ text: `k${i}`, src: [] }));
    const text = JSON.stringify({ title: 'T', overview: 'O', keyPoints: many, decisions: [], actionItems: [], openQuestions: [] });
    const usages: unknown[] = [];
    const { updater } = make([{ text, usage: { input_tokens: 500, output_tokens: 80 }, model: 'haiku-real' }]);
    const n = await updater.update(req([seg(0), seg(1), seg(2)]), { onUsage: (u) => usages.push(u) });
    expect(n).toMatchObject({
      sessionId: 's1',
      kind: 'live',
      origin: 'generated',
      translatedFrom: null,
      language: 'tr',
      coveredSegmentCount: 3,
      model: 'haiku-real',
    });
    expect(n.keyPoints).toHaveLength(8);
    expect(usages).toEqual([{ inputTokens: 500, outputTokens: 80 }]);
  });

  it('maps src indices of new notes to segment ids', async () => {
    const { updater } = make([{ text: GOOD }]);
    const segs = Array.from({ length: 7 }, (_, i) => seg(i));
    const n = await updater.update(req(segs));
    expect(n.keyPoints[0]?.sourceSegmentIds).toEqual(['seg-5']);
  });

  it('without new lines returns the previous draft and makes no API call', async () => {
    const { updater, calls } = make([{ text: GOOD }]);
    const segs = [seg(0), seg(1), seg(2), seg(3)];
    const n = await updater.update(req(segs, prevNotes(4)));
    expect(calls).toHaveLength(0);
    expect(n.title).toBe('Eski');
    expect(n.coveredSegmentCount).toBe(4);
  });

  it('with no usable lines and no previous draft returns an empty draft without a call', async () => {
    const { updater, calls } = make([{ text: GOOD }]);
    const n = await updater.update(req([seg(0, ' ')]));
    expect(calls).toHaveLength(0);
    expect(n).toMatchObject({ title: 'Toplantı notları', keyPoints: [] });
  });
});

describe('ClaudeLiveNotesUpdater failures (no retry)', () => {
  const segs = [seg(0), seg(1)];
  it('refusal -> NOTES_REFUSED non-retryable', async () => {
    const { updater } = make([{ stop_reason: 'refusal' }]);
    await expect(updater.update(req(segs))).rejects.toMatchObject({ code: 'NOTES_REFUSED', retryable: false });
  });

  it('max_tokens -> retryable NOTES_FAILED (live)', async () => {
    const { updater } = make([{ stop_reason: 'max_tokens', text: GOOD }]);
    await expect(updater.update(req(segs))).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true });
  });

  it('unusable output -> retryable NOTES_FAILED, exactly one call', async () => {
    const { updater, calls } = make([{ text: 'garbage' }, { text: GOOD }]);
    await expect(updater.update(req(segs))).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true });
    expect(calls).toHaveLength(1);
  });

  it('5xx and 429 are NOT retried automatically', async () => {
    const e500 = new Anthropic.InternalServerError(500, { type: 'error' } as never, 'boom', new Headers());
    const { updater, calls } = make([{ error: e500 }, { text: GOOD }]);
    await expect(updater.update(req(segs))).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true });
    expect(calls).toHaveLength(1);
  });

  it('401 -> LLM_AUTH_FAILED', async () => {
    const e = new Anthropic.AuthenticationError(401, { type: 'error' } as never, 'bad key sk-secret-key', new Headers());
    const { updater } = make([{ error: e }]);
    const err = (await updater.update(req(segs)).catch((x: unknown) => x)) as Error;
    expect(err).toMatchObject({ code: 'LLM_AUTH_FAILED', retryable: false });
    expect(err.message).not.toContain('sk-secret-key');
  });

  it('timeout -> NOTES_TIMEOUT and the request signal is aborted', async () => {
    const { updater, calls } = make([{ hang: true }], { timeoutMs: 30 });
    await expect(updater.update(req(segs))).rejects.toMatchObject({ code: 'NOTES_TIMEOUT' });
    expect(calls[0]?.signal?.aborted).toBe(true);
  });

  it('caller abort rejects, already-aborted makes no call', async () => {
    const { updater, calls } = make([{ hang: true }], { timeoutMs: 5000 });
    const c = new AbortController();
    const p = updater.update(req(segs), { signal: c.signal });
    setTimeout(() => c.abort(), 10);
    await expect(p).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: false });
    const pre = new AbortController();
    pre.abort();
    await expect(updater.update(req(segs), { signal: pre.signal })).rejects.toMatchObject({ code: 'NOTES_FAILED' });
    expect(calls).toHaveLength(1);
  });

  it('toJSON never exposes the key', () => {
    expect(JSON.stringify(ClaudeLiveNotesUpdater.fromApiKey('sk-secret-key'))).not.toContain('sk-secret-key');
  });
});
