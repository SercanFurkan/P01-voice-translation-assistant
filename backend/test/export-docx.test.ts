import { unzipSync, strFromU8 } from 'fflate';
import { describe, expect, it } from 'vitest';
import { buildExportDocument } from '../src/export/doc-model';
import { buildDocx } from '../src/export/docx';
import { READY_INFO, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

async function documentXml(view: ReturnType<typeof sampleView>, lang: 'all' | 'tr' | 'en' = 'all', include: ('notes' | 'transcript')[] = ['notes', 'transcript']): Promise<string> {
  const buf = await buildDocx(buildExportDocument(view, { lang, include, timeZone: 'UTC' }));
  expect(buf.subarray(0, 2).toString()).toBe('PK');
  const files = unzipSync(new Uint8Array(buf));
  return strFromU8(files['word/document.xml']!);
}
const trEn = () => sampleView({ notes: structuredClone(READY_INFO), finalNotes: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
const rows = (xml: string): number => (xml.match(/<w:tr[ >]/g) ?? []).length;

describe('DOCX export', () => {
  it('keeps Turkish characters', async () => {
    const notes = { ...SAMPLE_NOTES_TR, overview: 'ığüşöç İ karakterleri' };
    const xml = await documentXml(sampleView({ finalNotes: [notes] }));
    expect(xml).toContain('ığüşöç İ karakterleri');
    expect(xml).toContain('Sürüm planlaması');
  });

  it('has exactly one table row per action item plus the header row, per notes variant', async () => {
    const xml = await documentXml(trEn(), 'tr', ['notes']);
    expect(SAMPLE_NOTES_TR.actionItems).toHaveLength(2);
    expect(rows(xml)).toBe(3);
    expect(xml).toContain('Sorumlu');
    expect(xml).toContain('Belirtilmedi'); // null owner/due
    const both = await documentXml(trEn(), 'all', ['notes']);
    expect(rows(both)).toBe(6);
  });

  it('writes headings, bullets, timestamps and the bilingual transcript', async () => {
    const xml = await documentXml(trEn());
    expect(xml).toContain('w:val="Heading1"');
    expect(xml).toContain('<w:numPr>'); // bullet list
    expect(xml).toContain('00:00:05');
    expect(xml).toContain('Merhaba, herkese günaydın.');
    expect(xml).toContain('Hello, good morning everyone.');
    expect(xml).toContain('[translation unavailable]');
  });

  it('breaks a multi-line overview into line breaks, never a literal newline inside a run', async () => {
    const xml = await documentXml(trEn(), 'tr', ['notes']);
    expect(xml).toMatch(/Ekip cuma günü yayına çıkmayı kararlaştırdı\.<\/w:t><\/w:r><w:r>(?:(?!<\/w:r>).)*<w:br\/>(?:(?!<\/w:r>).)*<w:t[^>]*>Dokümantasyon hâlâ açık\./);
    expect(xml).not.toMatch(/<w:t[^>]*>[^<]*\n[^<]*<\/w:t>/);
  });

  it('uses the localized transcript labels of the document model (same as the PDF)', async () => {
    const empty = sampleView({ segments: [], durationMs: 0 });
    const tr = await documentXml(empty, 'all', ['transcript']);
    expect(tr).toContain('Transkript');
    expect(tr).toContain('Konuşma yazıya dökülmedi.');
    const en = await documentXml(sampleView({ segments: [], config: { ...sampleView().config, sourceLanguage: 'en', targetLanguage: 'tr' } }), 'all', ['transcript']);
    expect(en).toContain('No speech was transcribed.');
  });

  it('shows speakers when present', async () => {
    const doc = buildExportDocument(trEn(), { lang: 'all', include: ['transcript'], speakers: { version: 1, speakerName: () => undefined, nameFor: (id) => (id === 'seg-000001' ? 'Ayşe' : null) } });
    const files = unzipSync(new Uint8Array(await buildDocx(doc)));
    expect(strFromU8(files['word/document.xml']!)).toContain('Ayşe: ');
  });

  it('Arabic paragraphs are bidi with rtl runs; Latin ones are not', async () => {
    const ar = { ...SAMPLE_NOTES_TR, language: 'ar' as const, title: 'تخطيط', overview: 'اتفق الفريق', keyPoints: [], decisions: [], openQuestions: [] };
    const arXml = await documentXml(sampleView({ finalNotes: [ar] }), 'all', ['notes']);
    expect(arXml).toContain('<w:bidi/>');
    expect(arXml).toContain('<w:rtl/>');
    expect(arXml).toContain('اتفق الفريق');
    const trXml = await documentXml(trEn(), 'tr', ['notes']);
    expect(trXml).not.toContain('<w:bidi/>');
    expect(trXml).not.toContain('<w:rtl/>');
  });
});
