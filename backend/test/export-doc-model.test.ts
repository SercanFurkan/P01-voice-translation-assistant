import { describe, expect, it } from 'vitest';
import { buildExportDocument, type SpeakerDirectory } from '../src/export/doc-model';
import { READY_INFO, SAMPLE_LIVE, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const UTC = 'UTC';
const both = ['notes', 'transcript'] as const;
const trOnly = () =>
  sampleView({
    config: { ...sampleView().config, notesLanguages: ['tr'] },
    notes: { variants: [READY_INFO.variants[0]!] },
    finalNotes: [SAMPLE_NOTES_TR],
  });
const trEn = () => sampleView({ notes: structuredClone(READY_INFO), finalNotes: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });

describe('buildExportDocument', () => {
  it('tr only: one notes block with resolved times and the bilingual transcript', () => {
    const doc = buildExportDocument(trOnly(), { lang: 'all', include: both, timeZone: UTC });
    expect(doc.notes).toHaveLength(1);
    const n = doc.notes[0]!;
    expect(n.language).toBe('tr');
    expect(n.draft).toBe(false);
    expect(n.title).toBe('Sürüm planlaması');
    expect(n.keyPoints[0]).toEqual({ text: 'Testler tamamlandı', time: '00:00:05' });
    expect(n.keyPoints[1]!.time).toBeNull();
    // earliest supporting segment wins
    expect(n.decisions[0]!.time).toBe('00:00:05');
    expect(doc.language).toBe('tr');
    expect(doc.dir).toBe('ltr');
    expect(doc.title).toBe('Sürüm planlaması');
    expect(doc.metaParts[0]).toBe('2026-11-20 14:03');
    expect(doc.transcript).toHaveLength(6);
    expect(doc.transcript![0]).toMatchObject({ time: '00:00:05', marker: 'tr', text: 'Merhaba, herkese günaydın.' });
    expect(doc.transcript![0]!.translation).toEqual({ language: 'en', dir: 'ltr', text: 'Hello, good morning everyone.' });
  });

  it('tr + en: both variants in order, translated meta part, multi-line text collapsed', () => {
    const doc = buildExportDocument(trEn(), { lang: 'all', include: both, timeZone: UTC });
    expect(doc.notes.map((b) => b.language)).toEqual(['tr', 'en']);
    expect(doc.notes[1]!.metaParts).toContain('translated from Türkçe');
    expect(doc.transcript![5]).toMatchObject({ marker: 'unknown', text: 'Belirsiz dil ikinci satır' });
    expect(doc.transcript![5]!.translation!.text).toBe('Unknown language second line');
    expect(doc.transcript![2]!.translation!.text).toBe('[translation unavailable]');
    expect(doc.transcript![3]!.translation).toBeNull();
    expect(doc.transcript![4]!.translation!.text).toBe('[translation pending]');
  });

  it('draft fallback: the live draft is flagged and labelled', () => {
    const doc = buildExportDocument(sampleView({ liveNotes: SAMPLE_LIVE }), { lang: 'all', include: ['notes'], timeZone: UTC });
    expect(doc.notes).toHaveLength(1);
    expect(doc.notes[0]!.draft).toBe(true);
    expect(doc.notes[0]!.metaParts.at(-1)).toBe('Taslak (canlı notlar), son notlar hazır değil');
    expect(doc.transcript).toBeNull();
  });

  it('empty sections stay empty arrays / empty overview', () => {
    const empty = { ...SAMPLE_NOTES_TR, overview: '', keyPoints: [], decisions: [], actionItems: [], openQuestions: [] };
    const doc = buildExportDocument(sampleView({ finalNotes: [empty] }), { lang: 'all', include: ['notes'], timeZone: UTC });
    const n = doc.notes[0]!;
    expect([n.overview, n.keyPoints, n.decisions, n.actionItems, n.openQuestions]).toEqual(['', [], [], [], []]);
  });

  it('null owner and due resolve to the "not stated" label of the notes language', () => {
    const doc = buildExportDocument(trEn(), { lang: 'all', include: ['notes'], timeZone: UTC });
    const [tr, en] = doc.notes;
    expect(tr!.actionItems[1]).toMatchObject({ owner: 'Belirtilmedi', ownerStated: false, due: 'Belirtilmedi', dueStated: false });
    expect(en!.actionItems[1]).toMatchObject({ owner: 'Not stated', due: 'Not stated' });
    expect(tr!.actionItems[0]).toMatchObject({ owner: 'Ahmet', ownerStated: true, due: '2026-11-27', time: '01:02:05' });
  });

  it('action-item owner: current speaker name, else owner text, else "not stated"', () => {
    const notes = {
      ...SAMPLE_NOTES_EN,
      actionItems: [
        { owner: 'Old', task: 'A', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-1' },
        { owner: 'Kept', task: 'B', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-9' },
        { owner: null, task: 'C', due: null, sourceSegmentIds: [], ownerSpeakerId: 'spk-9' },
        { owner: 'NoId', task: 'D', due: null, sourceSegmentIds: [] },
      ],
    };
    const view = sampleView({ notes: structuredClone(READY_INFO), finalNotes: [notes] });
    const dir: SpeakerDirectory = { version: 2, nameFor: () => null, speakerName: (id) => (id === 'spk-1' ? 'Ayşe' : undefined) };
    const items = buildExportDocument(view, { lang: 'en', include: ['notes'], speakers: dir, timeZone: UTC }).notes[0]!.actionItems;
    expect(items.map((a) => [a.owner, a.ownerStated])).toEqual([['Ayşe', true], ['Kept', true], ['Not stated', false], ['NoId', true]]);
    const plain = buildExportDocument(view, { lang: 'en', include: ['notes'], timeZone: UTC }).notes[0]!.actionItems;
    expect(plain[0]!.owner).toBe('Old');
  });

  it('without speakers: no names; with speakers: names on entries and unique list', () => {
    const none = buildExportDocument(trOnly(), { lang: 'all', include: ['transcript'], timeZone: UTC });
    expect(none.speakers).toEqual([]);
    expect(none.transcript!.every((e) => e.speaker === null)).toBe(true);
    const dir: SpeakerDirectory = { version: 3, speakerName: () => undefined, nameFor: (id) => (id === 'seg-000001' ? 'Ayşe' : id === 'seg-000002' ? 'Bob' : id === 'seg-000003' ? 'Ayşe' : null) };
    const doc = buildExportDocument(trOnly(), { lang: 'all', include: ['transcript'], speakers: dir, timeZone: UTC });
    expect(doc.transcript![0]!.speaker).toBe('Ayşe');
    expect(doc.transcript![3]!.speaker).toBeNull();
    expect(doc.speakers).toEqual(['Ayşe', 'Bob']);
  });

  it('monolingual rule: each segment once, translation substituted, nothing dropped', () => {
    const doc = buildExportDocument(trEn(), { lang: 'en', include: ['transcript'], timeZone: UTC });
    const t = doc.transcript!;
    expect(t).toHaveLength(6);
    expect(t.every((e) => e.translation === null)).toBe(true);
    expect(t[0]).toMatchObject({ marker: 'tr→en', language: 'en', text: 'Hello, good morning everyone.' });
    expect(t[1]).toMatchObject({ marker: 'en', text: 'Thanks, shall we start?' }); // already English: original
    expect(t[2]).toMatchObject({ marker: 'en', text: '[translation unavailable]' });
    expect(t[3]).toMatchObject({ marker: 'en', text: 'Only English here.' });
    expect(t[4]).toMatchObject({ marker: 'en', text: '[translation pending]' });
    expect(t[5]).toMatchObject({ marker: 'unknown→en', text: 'Unknown language second line' });
  });

  it('monolingual rule: translation into another language keeps the original with its own marker', () => {
    const doc = buildExportDocument(trEn(), { lang: 'tr', include: ['transcript'], timeZone: UTC });
    const t = doc.transcript!;
    expect(t[0]).toMatchObject({ marker: 'tr', text: 'Merhaba, herkese günaydın.' });
    expect(t[1]).toMatchObject({ marker: 'en→tr', language: 'tr', text: 'Teşekkürler, başlayalım mı?' });
    expect(t[3]).toMatchObject({ marker: 'en', text: 'Only English here.' }); // skipped: original, own marker
    expect(t[5]).toMatchObject({ marker: 'unknown', language: null });
  });

  it('Arabic is rtl per block and entry', () => {
    const ar = { ...SAMPLE_NOTES_TR, language: 'ar' as const, title: 'عنوان' };
    const segs = sampleView().segments;
    segs[0] = { ...segs[0]!, language: 'ar', text: 'مرحبا' };
    const doc = buildExportDocument(sampleView({ finalNotes: [ar], segments: segs }), { lang: 'all', include: both, timeZone: UTC });
    expect(doc.dir).toBe('rtl');
    expect(doc.notes[0]!.dir).toBe('rtl');
    expect(doc.transcript![0]!.dir).toBe('rtl');
    expect(doc.transcript![0]!.translation!.dir).toBe('ltr');
  });

  it('include controls the parts; no notes at all gives a transcript-based title', () => {
    const doc = buildExportDocument(sampleView(), { lang: 'all', include: both, timeZone: UTC });
    expect(doc.notes).toEqual([]);
    expect(doc.title).toBe('Meeting transcript — 2026-11-20 14:03');
    expect(buildExportDocument(trOnly(), { lang: 'all', include: ['notes'] }).transcript).toBeNull();
    expect(buildExportDocument(trOnly(), { lang: 'all', include: ['transcript'] }).notes).toEqual([]);
  });
});
