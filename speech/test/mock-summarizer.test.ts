import { describe, expect, it } from 'vitest';
import type { SessionConfig, SummaryRequest, TranscriptSegment } from '@p01/shared';
import { MockSummarizer } from '../src/summary/mock-summarizer';

const CONFIG: SessionConfig = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  summaryLanguage: 'en',
  audioSources: ['mic'],
  translatePartials: false,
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

function request(segments: TranscriptSegment[]): SummaryRequest {
  return {
    sessionId: 'sess-1',
    language: 'en',
    config: CONFIG,
    segments,
    startedAt: '2026-11-20T10:00:00.000Z',
    endedAt: '2026-11-20T10:30:00.000Z',
  };
}

describe('MockSummarizer', () => {
  it('builds a valid, deterministic summary', async () => {
    const s = new MockSummarizer();
    const req = request([seg(1, 'Hello team'), seg(2, 'We ship Friday'), seg(3, 'Ahmet writes docs'), seg(4, 'Bye')]);
    const a = await s.summarize(req);
    const b = await s.summarize(req);
    expect(a).toEqual(b);
    expect(a).toMatchObject({
      sessionId: 'sess-1',
      language: 'en',
      title: 'Mock summary',
      model: 'mock',
      generatedAt: '2026-11-20T10:30:00.000Z',
    });
    expect(a.decisions.length).toBeGreaterThanOrEqual(1);
    expect(a.actionItems.length).toBeGreaterThanOrEqual(1);
    expect(a.decisions[0]?.sourceSegmentIds).toEqual(['seg-000001']);
    expect(a.actionItems[0]).toMatchObject({ owner: null, due: null, sourceSegmentIds: ['seg-000004'] });
    expect(a.keyPoints).toEqual(['Hello team', 'We ship Friday', 'Ahmet writes docs']);
    expect(a.overview).toContain('4 segment(s)');
  });

  it('works with a single segment', async () => {
    const s = await new MockSummarizer().summarize(request([seg(1, 'Only one')]));
    expect(s.decisions).toHaveLength(1);
    expect(s.actionItems).toHaveLength(1);
  });

  it('rejects with non-retryable TRANSCRIPT_EMPTY for zero segments (even with a fault set)', async () => {
    const s = new MockSummarizer({ faults: { summaryError: 'SUMMARY_FAILED' } });
    await expect(s.summarize(request([]))).rejects.toMatchObject({ code: 'TRANSCRIPT_EMPTY', retryable: false });
  });

  it('summaryError fault rejects with that code and a matching retryable flag', async () => {
    const failed = new MockSummarizer({ faults: { summaryError: 'SUMMARY_FAILED' } });
    await expect(failed.summarize(request([seg(1, 'x')]))).rejects.toMatchObject({
      code: 'SUMMARY_FAILED',
      retryable: true,
    });
    const refused = new MockSummarizer({ faults: { summaryError: 'SUMMARY_REFUSED' } });
    await expect(refused.summarize(request([seg(1, 'x')]))).rejects.toMatchObject({
      code: 'SUMMARY_REFUSED',
      retryable: false,
    });
  });

  it('rejects when already aborted', async () => {
    const c = new AbortController();
    c.abort();
    await expect(new MockSummarizer().summarize(request([seg(1, 'x')]), { signal: c.signal })).rejects.toMatchObject({
      code: 'SUMMARY_FAILED',
    });
  });
});
