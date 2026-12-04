import { describe, expect, it } from 'vitest';
import { ExportCache, cacheKey, notesVersion, speakersVersion, type CacheKeyParts } from '../src/export/cache';
import { READY_INFO, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, SAMPLE_LIVE, sampleView } from './helpers/sample';

const parts = (over: Partial<CacheKeyParts> = {}): CacheKeyParts => ({
  sessionId: 's1', format: 'docx', lang: 'all', include: ['notes', 'transcript'], preset: null, notesVersion: 'v1', speakersVersion: 0, ...over,
});
const put = (c: ExportCache, p: CacheKeyParts, size = 1) => c.set(cacheKey(p), p, Buffer.alloc(size));

describe('ExportCache', () => {
  it('evicts the least recently used entry beyond the entry limit', () => {
    const c = new ExportCache(2, 1000);
    const [a, b, d] = [parts({ lang: 'tr' }), parts({ lang: 'en' }), parts({ format: 'pdf' })];
    put(c, a);
    put(c, b);
    c.get(cacheKey(a)); // a is now fresher than b
    put(c, d);
    expect(c.get(cacheKey(b))).toBeNull();
    expect(c.get(cacheKey(a))).not.toBeNull();
    expect(c.size).toBe(2);
  });

  it('evicts by total bytes and refuses a single oversized entry', () => {
    const c = new ExportCache(10, 10);
    put(c, parts({ lang: 'tr' }), 6);
    put(c, parts({ lang: 'en' }), 6);
    expect(c.size).toBe(1);
    put(c, parts({ format: 'pdf' }), 11);
    expect(c.size).toBe(1);
  });

  it('evictStale drops only that session\'s entries with other versions', () => {
    const c = new ExportCache();
    put(c, parts({ notesVersion: 'old' }));
    put(c, parts({ speakersVersion: 1 }));
    put(c, parts({ notesVersion: 'new' }));
    put(c, parts({ sessionId: 's2', notesVersion: 'old' }));
    c.evictStale('s1', 'new', 0);
    expect(c.size).toBe(2);
  });

  it('the key differs per format, lang, include, preset and versions', () => {
    const keys = new Set([parts(), parts({ format: 'pdf' }), parts({ lang: 'tr' }), parts({ include: ['notes'] }), parts({ preset: 'notebooklm' }), parts({ notesVersion: 'x' }), parts({ speakersVersion: 2 })].map(cacheKey));
    expect(keys.size).toBe(7);
  });
});

describe('notesVersion / speakersVersion', () => {
  const ready = () => sampleView({ notes: structuredClone(READY_INFO), finalNotes: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
  it('is stable for identical state and changes with generatedAt, model, draft, status or segment count', () => {
    const base = notesVersion(ready());
    expect(notesVersion(ready())).toBe(base);
    expect(notesVersion(sampleView({ ...ready(), finalNotes: [{ ...SAMPLE_NOTES_TR, generatedAt: '2026-11-21T00:00:00.000Z' }, SAMPLE_NOTES_EN] }))).not.toBe(base);
    expect(notesVersion(sampleView({ ...ready(), finalNotes: [{ ...SAMPLE_NOTES_TR, model: 'other' }, SAMPLE_NOTES_EN] }))).not.toBe(base);
    expect(notesVersion(sampleView({ ...ready(), liveNotes: SAMPLE_LIVE }))).not.toBe(base);
    expect(notesVersion(sampleView({ ...ready(), segments: ready().segments.slice(1) }))).not.toBe(base);
    const failed = ready();
    failed.notes.variants[1]!.status = 'failed';
    expect(notesVersion(failed)).not.toBe(base);
  });
  it('speakersVersion is 0 without a directory', () => {
    expect(speakersVersion(null)).toBe(0);
    expect(speakersVersion({ version: 4, speakerName: () => undefined, nameFor: () => null })).toBe(4);
  });
});

describe('ExportCache.evictSession', () => {
  it('drops every entry of the session and keeps the others', () => {
    const c = new ExportCache();
    const a = parts({ lang: 'tr' });
    const b = parts({ lang: 'en', notesVersion: 'v2' });
    const other = parts({ sessionId: 's2' });
    for (const p of [a, b, other]) put(c, p, 10);
    c.evictSession('s1');
    expect(c.get(cacheKey(a))).toBeNull();
    expect(c.get(cacheKey(b))).toBeNull();
    expect(c.get(cacheKey(other))).not.toBeNull();
    expect(c.size).toBe(1);
    c.evictSession('nope'); // unknown id is a no-op
    expect(c.size).toBe(1);
  });
});
