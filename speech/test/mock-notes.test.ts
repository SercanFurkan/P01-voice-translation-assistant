import { describe, expect, it } from 'vitest';
import type { LiveNotesRequest, MeetingNotes, NotesRequest, SessionConfig, TranscriptSegment } from '@p01/shared';
import { MockNotesGenerator } from '../src/notes/mock-notes-generator';
import { MockLiveNotesUpdater } from '../src/notes/mock-live-notes';
import { MockNotesTranslator } from '../src/notes/mock-notes-translator';

const CONFIG: SessionConfig = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  notesLanguages: ['tr', 'en'],
  audioSources: ['mic'],
  translatePartials: false,
  liveNotes: true,
};

function seg(i: number, text: string): TranscriptSegment {
  return {
    id: `seg-00000${i}`,
    index: i - 1,
    text,
    language: 'en',
    startMs: i * 1000,
    endMs: i * 1000 + 900,
    source: 'mixed',
    translation: null,
    finalizedAt: '2026-11-20T10:00:00.000Z',
  };
}

const SEGS = [seg(1, 'Hello team'), seg(2, 'We ship Friday'), seg(3, 'Ahmet writes docs'), seg(4, 'Bye')];

function finalRequest(segments: TranscriptSegment[]): NotesRequest {
  return {
    sessionId: 'sess-1',
    language: 'en',
    config: CONFIG,
    segments,
    startedAt: '2026-11-20T10:00:00.000Z',
    endedAt: '2026-11-20T10:30:00.000Z',
  };
}

function liveRequest(segments: TranscriptSegment[], previous: MeetingNotes | null = null): LiveNotesRequest {
  return { sessionId: 'sess-1', language: 'en', config: CONFIG, segments, previous, startedAt: '2026-11-20T10:00:00.000Z' };
}

describe('MockNotesGenerator', () => {
  it('builds valid, deterministic final notes', async () => {
    const g = new MockNotesGenerator();
    const a = await g.generate(finalRequest(SEGS));
    expect(a).toEqual(await g.generate(finalRequest(SEGS)));
    expect(a).toMatchObject({
      sessionId: 'sess-1',
      kind: 'final',
      language: 'en',
      origin: 'generated',
      translatedFrom: null,
      title: 'Mock notes',
      model: 'mock',
      generatedAt: '2026-11-20T10:30:00.000Z',
      coveredSegmentCount: 4,
    });
    expect(a.keyPoints.map((k) => k.text)).toEqual(['Hello team', 'We ship Friday', 'Ahmet writes docs']);
    expect(a.overview).toContain('4 segment(s)');
    expect(a.decisions[0]?.sourceSegmentIds).toEqual(['seg-000001']);
    expect(a.actionItems[0]).toMatchObject({ owner: 'Mock owner', due: null, sourceSegmentIds: ['seg-000004'] });
    expect(a.openQuestions[0]?.sourceSegmentIds).toEqual(['seg-000004']);
  });

  it('works with a single segment and reports usage', async () => {
    const usages: unknown[] = [];
    const n = await new MockNotesGenerator().generate(finalRequest([seg(1, 'Only one')]), {
      onUsage: (u) => usages.push(u),
    });
    expect(n.decisions).toHaveLength(1);
    expect(n.actionItems).toHaveLength(1);
    expect(n.openQuestions).toHaveLength(1);
    expect(usages).toHaveLength(1);
  });

  it('rejects TRANSCRIPT_EMPTY (non-retryable) before faults and delay', async () => {
    const g = new MockNotesGenerator({ faults: { notesError: 'NOTES_FAILED', notesDelayMs: 60_000 } });
    await expect(g.generate(finalRequest([]))).rejects.toMatchObject({ code: 'TRANSCRIPT_EMPTY', retryable: false });
  });

  it('notesError rejects with that code and a matching retryable flag', async () => {
    const failed = new MockNotesGenerator({ faults: { notesError: 'NOTES_FAILED' } });
    await expect(failed.generate(finalRequest(SEGS))).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true });
    const refused = new MockNotesGenerator({ faults: { notesError: 'NOTES_REFUSED' } });
    await expect(refused.generate(finalRequest(SEGS))).rejects.toMatchObject({ code: 'NOTES_REFUSED', retryable: false });
  });

  it('notesDelayMs delays, and an abort during the delay rejects', async () => {
    const g = new MockNotesGenerator({ faults: { notesDelayMs: 40 } });
    const t0 = Date.now();
    await g.generate(finalRequest(SEGS));
    expect(Date.now() - t0).toBeGreaterThanOrEqual(35);

    const slow = new MockNotesGenerator({ faults: { notesDelayMs: 60_000 } });
    const c = new AbortController();
    const p = slow.generate(finalRequest(SEGS), { signal: c.signal });
    c.abort();
    await expect(p).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: false });
  });

  it('rejects when already aborted', async () => {
    const c = new AbortController();
    c.abort();
    await expect(new MockNotesGenerator().generate(finalRequest(SEGS), { signal: c.signal })).rejects.toMatchObject({
      code: 'NOTES_FAILED',
    });
  });
});

describe('MockLiveNotesUpdater', () => {
  it('builds a deterministic draft from the last 5 segments without the wall clock', async () => {
    const segs = [1, 2, 3, 4, 5, 6, 7].map((i) => seg(i, `line ${i}`));
    const u = new MockLiveNotesUpdater();
    const a = await u.update(liveRequest(segs));
    expect(a).toEqual(await u.update(liveRequest(segs)));
    expect(a).toMatchObject({
      kind: 'live',
      origin: 'generated',
      translatedFrom: null,
      title: 'Mock live notes',
      model: 'mock',
      coveredSegmentCount: 7,
      generatedAt: '2026-11-20T10:00:07.900Z',
    });
    expect(a.keyPoints.map((k) => k.text)).toEqual(['[live] line 3', '[live] line 4', '[live] line 5', '[live] line 6', '[live] line 7']);
    expect(a.keyPoints[0]?.sourceSegmentIds).toEqual(['seg-000003']);
  });

  it('handles an empty segment list', async () => {
    const a = await new MockLiveNotesUpdater().update(liveRequest([]));
    expect(a.coveredSegmentCount).toBe(0);
    expect(a.generatedAt).toBe('2026-11-20T10:00:00.000Z');
  });

  it('liveNotesError rejects every call', async () => {
    const u = new MockLiveNotesUpdater({ faults: { liveNotesError: 'LLM_AUTH_FAILED' } });
    await expect(u.update(liveRequest(SEGS))).rejects.toMatchObject({ code: 'LLM_AUTH_FAILED', retryable: false });
    await expect(u.update(liveRequest(SEGS))).rejects.toMatchObject({ code: 'LLM_AUTH_FAILED' });
  });

  it('liveNotesFailEvery fails every Nth call with a retryable NOTES_FAILED', async () => {
    const u = new MockLiveNotesUpdater({ faults: { liveNotesFailEvery: 2 } });
    await expect(u.update(liveRequest(SEGS))).resolves.toBeDefined();
    await expect(u.update(liveRequest(SEGS))).rejects.toMatchObject({ code: 'NOTES_FAILED', retryable: true });
    await expect(u.update(liveRequest(SEGS))).resolves.toBeDefined();
    await expect(u.update(liveRequest(SEGS))).rejects.toMatchObject({ code: 'NOTES_FAILED' });
  });
});

describe('MockNotesTranslator', () => {
  async function primary(): Promise<MeetingNotes> {
    const n = await new MockNotesGenerator().generate(finalRequest(SEGS));
    return {
      ...n,
      language: 'tr',
      actionItems: [
        { owner: 'Ayşe', task: 'Fiyat taslağı', due: '2026-11-27', sourceSegmentIds: ['seg-000002'] },
        { owner: null, task: 'Hukuka sor', due: 'gelecek hafta', sourceSegmentIds: [] },
      ],
    };
  }

  it('prefixes strings, keeps structure, owners, ISO dues and generatedAt', async () => {
    const src = await primary();
    const t = await new MockNotesTranslator().translateNotes({ notes: src, targetLanguage: 'en' });
    expect(t).toMatchObject({
      kind: 'final',
      language: 'en',
      origin: 'translated',
      translatedFrom: 'tr',
      title: '[en] Mock notes',
      model: 'mock-translator',
      generatedAt: src.generatedAt,
      coveredSegmentCount: src.coveredSegmentCount,
    });
    expect(t.overview).toBe(`[en] ${src.overview}`);
    expect(t.keyPoints).toEqual(src.keyPoints.map((k) => ({ ...k, text: `[en] ${k.text}` })));
    expect(t.decisions[0]?.sourceSegmentIds).toEqual(src.decisions[0]?.sourceSegmentIds);
    expect(t.actionItems).toEqual([
      { owner: 'Ayşe', task: '[en] Fiyat taslağı', due: '2026-11-27', sourceSegmentIds: ['seg-000002'] },
      { owner: null, task: '[en] Hukuka sor', due: '[en] gelecek hafta', sourceSegmentIds: [] },
    ]);
    expect(t.openQuestions[0]?.text).toBe(`[en] ${src.openQuestions[0]?.text}`);
  });

  it('notesTranslateError rejects with that code', async () => {
    const tr = new MockNotesTranslator({ faults: { notesTranslateError: 'NOTES_TRANSLATION_FAILED' } });
    await expect(tr.translateNotes({ notes: await primary(), targetLanguage: 'en' })).rejects.toMatchObject({
      code: 'NOTES_TRANSLATION_FAILED',
      retryable: true,
    });
  });

  it('rejects when already aborted', async () => {
    const c = new AbortController();
    c.abort();
    await expect(
      new MockNotesTranslator().translateNotes({ notes: await primary(), targetLanguage: 'en' }, { signal: c.signal }),
    ).rejects.toMatchObject({ code: 'NOTES_TRANSLATION_FAILED' });
  });
});
