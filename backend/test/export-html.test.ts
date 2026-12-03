import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildExportDocument } from '../src/export/doc-model';
import { escapeHtml } from '../src/export/html/escape';
import { renderExportHtml } from '../src/export/html/render';
import { READY_INFO, SAMPLE_LIVE, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const dir = new URL('./fixtures/export/', import.meta.url);
/** Compares with the golden file; only `UPDATE_GOLDEN=1` (re)writes it, a missing file fails. */
function golden(name: string, actual: string): void {
  const url = new URL(name, dir);
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(dir, { recursive: true });
    writeFileSync(url, actual);
  }
  if (!existsSync(url)) throw new Error(`Missing golden file ${name}. Run with UPDATE_GOLDEN=1 to create it, then review it.`);
  expect(actual).toBe(readFileSync(url, 'utf8'));
}

const html = (view: ReturnType<typeof sampleView>, lang: 'all' | 'tr' | 'en' | 'ar' = 'all', include: ('notes' | 'transcript')[] = ['notes', 'transcript']) =>
  renderExportHtml(buildExportDocument(view, { lang, include, timeZone: 'UTC' }));

const trOnly = () =>
  sampleView({
    config: { ...sampleView().config, notesLanguages: ['tr'] },
    notes: { variants: [READY_INFO.variants[0]!] },
    finalNotes: [SAMPLE_NOTES_TR],
  });
const trEn = () => sampleView({ notes: structuredClone(READY_INFO), finalNotes: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });

describe('export HTML goldens', () => {
  it('tr only', () => golden('html-tr.html', html(trOnly())));
  it('tr + en', () => golden('html-tr-en.html', html(trEn())));
  it('draft fallback', () => golden('html-draft.html', html(sampleView({ liveNotes: SAMPLE_LIVE }))));

  it('Arabic RTL', () => {
    const ar = {
      ...SAMPLE_NOTES_TR,
      language: 'ar' as const,
      title: 'تخطيط الإصدار',
      overview: 'اتفق الفريق على الإصدار يوم الجمعة.',
      keyPoints: [{ text: 'اكتملت الاختبارات', sourceSegmentIds: ['seg-000001'] }],
      decisions: [],
      actionItems: [{ owner: 'أحمد', task: 'تحديث الدليل', due: null, sourceSegmentIds: [] }],
      openQuestions: [],
    };
    const segs = sampleView().segments.slice(0, 2);
    segs[0] = { ...segs[0]!, language: 'ar', text: 'مرحبا بالجميع' };
    const out = html(sampleView({ finalNotes: [ar], segments: segs }));
    expect(out).toContain('<html lang="ar" dir="rtl">');
    expect(out).toContain('<section class="notes" lang="ar" dir="rtl">');
    expect(out).toContain('<div lang="ar" dir="rtl"><span class="time">[00:00:05]</span>');
    golden('html-ar.html', out);
  });

  it('injection: markup in transcript and notes is escaped', () => {
    const evil = `<script>alert(1)</script> <img src=x onerror=alert(2)> &amp; "q" 'a'`;
    const notes = {
      ...SAMPLE_NOTES_TR,
      title: evil,
      overview: evil,
      keyPoints: [{ text: evil, sourceSegmentIds: [] }],
      actionItems: [{ owner: evil, task: evil, due: evil, sourceSegmentIds: [] }],
    };
    const segs = sampleView().segments.slice(0, 1);
    segs[0] = { ...segs[0]!, text: evil, translation: { status: 'done', language: 'en', text: evil } };
    const view = sampleView({ finalNotes: [notes], segments: segs, config: { ...sampleView().config, notesLanguages: ['tr'] } });
    const out = html(view);
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/<img/i);
    expect(out).not.toContain('onerror=alert(2)>');
    expect(out).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(out).toContain('&amp;amp;');
    expect(out).toContain('&quot;q&quot;');
    expect(out).toContain('&#39;a&#39;');
    // the only <script-free> tags are ours
    expect(out.match(/<script|<img|<iframe/gi)).toBeNull();
    golden('html-injection.html', out);
  });

  it('has the CSP meta and no external references; font css is injected into the style block', () => {
    const out = renderExportHtml(buildExportDocument(trOnly(), { lang: 'all', include: ['notes'], timeZone: 'UTC' }), { fontCss: '@font-face{x:y}' });
    expect(out).toContain('http-equiv="Content-Security-Policy"');
    expect(out).toContain('default-src &#39;none&#39;');
    expect(out).toContain('<style>@font-face{x:y}');
    expect(out).not.toMatch(/https?:\/\//);
  });

  it('speakers appear when present', () => {
    const doc = buildExportDocument(trOnly(), {
      lang: 'all',
      include: ['transcript'],
      speakers: { version: 1, speakerName: () => undefined, nameFor: (id) => (id === 'seg-000001' ? 'Ayşe <b>' : null) },
      timeZone: 'UTC',
    });
    const out = renderExportHtml(doc);
    expect(out).toContain('<span class="speaker">Ayşe &lt;b&gt;:</span>');
  });
});

describe('escapeHtml', () => {
  it('escapes & < > " \'', () => expect(escapeHtml(`&<>"'`)).toBe('&amp;&lt;&gt;&quot;&#39;'));
});
