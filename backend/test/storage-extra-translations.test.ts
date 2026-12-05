import { describe, expect, it } from 'vitest';
import type { SegmentTranslation, TranscriptSegment } from '@p01/shared';
import { BACKENDS, openBackend } from './helpers/store-backends';
import { SAMPLE_CONFIG, SAMPLE_ID, sampleView } from './helpers/sample';

const cfg = { ...SAMPLE_CONFIG, extraTargetLanguages: ['de' as const, 'fr' as const] };
const pending = (language: 'de' | 'fr'): SegmentTranslation => ({ status: 'pending', language, text: null });
const segment = (n: number, extra: SegmentTranslation[]): TranscriptSegment => ({
  id: `seg-00000${n}`,
  index: n - 1,
  text: `Cümle ${n}.`,
  language: 'tr',
  startMs: n * 1000,
  endMs: n * 1000 + 500,
  source: 'mic',
  translation: { status: 'done', language: 'en', text: `Sentence ${n}.` },
  finalizedAt: '2026-11-20T14:03:10.000Z',
  extraTranslations: extra,
});

describe.each(BACKENDS)('extra translations (%s)', (backend) => {
  it('later states win and load keeps the config order of the languages', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ config: cfg, segments: [], state: 'active', endedAt: null }));
    await store.appendSegment(SAMPLE_ID, segment(1, [pending('de'), pending('fr')]));
    await store.appendExtraTranslation(SAMPLE_ID, 'seg-000001', { status: 'done', language: 'fr', text: 'Phrase 1.' });
    await store.appendExtraTranslation(SAMPLE_ID, 'seg-000001', { status: 'streaming', language: 'de', text: 'Satz' });
    await store.appendExtraTranslation(SAMPLE_ID, 'seg-000001', { status: 'done', language: 'de', text: 'Satz 1.' });
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.segments[0]!.extraTranslations).toEqual([
      { status: 'done', language: 'de', text: 'Satz 1.' },
      { status: 'done', language: 'fr', text: 'Phrase 1.' },
    ]);
    expect(loaded!.segments[0]!.translation).toEqual({ status: 'done', language: 'en', text: 'Sentence 1.' });
  });

  it('extras that never finished load as failed "interrupted" (like the primary)', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ config: cfg, segments: [], state: 'active', endedAt: null }));
    await store.appendSegment(SAMPLE_ID, segment(1, [pending('de'), pending('fr')]));
    await store.appendExtraTranslation(SAMPLE_ID, 'seg-000001', { status: 'done', language: 'fr', text: 'Phrase 1.' });
    const loaded = await store.load(SAMPLE_ID);
    const extras = loaded!.segments[0]!.extraTranslations!;
    expect(extras[0]).toMatchObject({ status: 'failed', language: 'de', error: { code: 'TRANSLATION_FAILED', message: 'Translation was interrupted.' } });
    expect(extras[1]).toEqual({ status: 'done', language: 'fr', text: 'Phrase 1.' });
  });

  it('a segment without extras loads without the field; an unknown segment is ignored', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ segments: [], state: 'active', endedAt: null }));
    const plain = segment(1, []);
    delete plain.extraTranslations;
    await store.appendSegment(SAMPLE_ID, plain);
    await store.appendExtraTranslation(SAMPLE_ID, 'seg-000099', { status: 'done', language: 'de', text: 'x' });
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.segments).toHaveLength(1);
    expect('extraTranslations' in loaded!.segments[0]!).toBe(false);
  });

  it('rewriteSegments replaces the extras with the given state', async () => {
    const store = openBackend(backend).store;
    await store.init(sampleView({ config: cfg, segments: [], state: 'active', endedAt: null }));
    await store.appendSegment(SAMPLE_ID, segment(1, [pending('de'), pending('fr')]));
    await store.rewriteSegments(SAMPLE_ID, [
      segment(1, [{ status: 'done', language: 'de', text: 'A' }, { status: 'failed', language: 'fr', text: null, error: { code: 'TRANSLATION_FAILED', message: 'x', retryable: true } }]),
    ]);
    const loaded = await store.load(SAMPLE_ID);
    expect(loaded!.segments[0]!.extraTranslations!.map((t) => [t.language, t.status])).toEqual([['de', 'done'], ['fr', 'failed']]);
  });
});

describe('db: deleting a meeting removes its extra translations', () => {
  it('leaves no row behind', async () => {
    const handle = openBackend('db');
    await handle.store.init(sampleView({ config: cfg, segments: [], state: 'active', endedAt: null }));
    await handle.store.appendSegment(SAMPLE_ID, segment(1, [pending('de')]));
    const { SqliteMeetingRepository } = await import('../src/meetings/sqlite-repository');
    expect(handle.db!.prepare('SELECT COUNT(*) AS n FROM extra_translations').get()!.n).toBe(1);
    new SqliteMeetingRepository(handle.db!).deleteSession(SAMPLE_ID);
    expect(handle.db!.prepare('SELECT COUNT(*) AS n FROM extra_translations').get()!.n).toBe(0);
  });
});
