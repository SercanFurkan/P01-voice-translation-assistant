import { describe, expect, it } from 'vitest';
import { buildExportDocument } from '../src/export/doc-model';
import {
  buildNotionBlocks,
  chunkBlocks,
  MAX_PAYLOAD_BYTES,
  splitText,
  type NotionBlock,
} from '../src/integrations/notion/blocks';
import { normalizePageId } from '../src/integrations/notion/client';
import { READY_INFO, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const para = (text: string): NotionBlock => ({ object: 'block', type: 'paragraph', paragraph: { rich_text: [{ type: 'text', text: { content: text } }] } });
const toggle = (n: number, text = 'x'): NotionBlock => ({
  object: 'block',
  type: 'toggle',
  toggle: { rich_text: [{ type: 'text', text: { content: 'Transcript' } }], children: Array.from({ length: n }, (_, i) => para(`${text}${i}`)) },
});
const contentOf = (b: NotionBlock): string => ((b[b.type] as { rich_text: Array<{ text: { content: string } }> }).rich_text.map((r) => r.text.content).join(''));
const plain = (blocks: NotionBlock[]): string[] => blocks.map(contentOf);
const bytes = (blocks: NotionBlock[]): number => Buffer.byteLength(JSON.stringify({ children: blocks }), 'utf8');

const trEn = () => sampleView({ notes: structuredClone(READY_INFO), finalNotes: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
const page = (view = trEn(), lang: 'all' | 'tr' = 'tr', include: ('notes' | 'transcript')[] = ['notes', 'transcript']) =>
  buildNotionBlocks(buildExportDocument(view, { lang, include, timeZone: 'UTC' }));

describe('splitText', () => {
  it('splits at exactly 2,000 characters', () => {
    expect(splitText('a'.repeat(2000))).toHaveLength(1);
    expect(splitText('a'.repeat(2001)).map((s) => s.length)).toEqual([2000, 1]);
    expect(splitText('')).toEqual([]);
  });

  it('never cuts a surrogate pair that straddles the boundary', () => {
    const text = `${'a'.repeat(1999)}😀b`;
    const parts = splitText(text);
    expect(parts).toEqual(['a'.repeat(1999), '😀b']);
    expect(parts.join('')).toBe(text);
    for (const p of parts) expect(p).not.toMatch(/[\ud800-\udbff]$|^[\udc00-\udfff]/);
    // every part stays within 2,000 code points whichever way the API counts
    expect(splitText('😀'.repeat(3000)).every((p) => [...p].length <= 2000 && p.length <= 2000)).toBe(true);
  });

  it('keeps Turkish and Arabic text intact', () => {
    const tr = 'ğüşıöçİĞÜŞÖÇ '.repeat(400);
    const ar = 'مرحبا بالجميع '.repeat(400);
    expect(splitText(tr).join('')).toBe(tr);
    expect(splitText(ar).join('')).toBe(ar);
  });
});

describe('buildNotionBlocks', () => {
  it('builds notes sections, to_do action items "Owner — task — due" and a Transcript toggle', () => {
    const { title, blocks } = page();
    expect(title).toBe('Sürüm planlaması');
    const types = blocks.map((b) => b.type);
    expect(types.at(-1)).toBe('toggle');
    const todos = blocks.filter((b) => b.type === 'to_do');
    expect(plain(todos)).toEqual(['Ahmet — Kılavuzu | dokümanı güncelle — 2026-11-27', 'Belirtilmedi — Notları gönder — Belirtilmedi']);
    expect((todos[0]!.to_do as { checked: boolean }).checked).toBe(false);
    const headings = plain(blocks.filter((b) => b.type === 'heading_2'));
    expect(headings).toEqual(['Özet', 'Öne çıkanlar', 'Kararlar', 'Takip işleri', 'Açık sorular']);
    const t = blocks.at(-1)!.toggle as { children: NotionBlock[] };
    expect(t.children).toHaveLength(6);
    expect(contentOf(t.children[0]!)).toBe('[00:00:05] Merhaba, herkese günaydın.');
  });

  it('keeps Turkish characters and shows both languages for lang=all', () => {
    const { blocks } = page(trEn(), 'all');
    const all = JSON.stringify(blocks);
    expect(all).toContain('Teşekkürler');
    const t = blocks.at(-1)!.toggle as { children: NotionBlock[] };
    expect(contentOf(t.children[0]!)).toContain('\n(en) Hello, good morning everyone.');
  });

  it('shows the none label in empty sections, never an empty list', () => {
    const empty = { ...SAMPLE_NOTES_TR, keyPoints: [], decisions: [], actionItems: [], openQuestions: [], overview: '' };
    const { blocks } = page(sampleView({ notes: { variants: [READY_INFO.variants[0]!] }, finalNotes: [empty] }), 'tr', ['notes']);
    expect(plain(blocks.filter((b) => b.type === 'paragraph')).filter((t) => t === 'None.')).toHaveLength(0);
    // Turkish none label
    const none = plain(blocks.filter((b) => b.type === 'paragraph')).filter((t) => t !== '' && !t.includes('·'));
    expect(none).toHaveLength(5);
    expect(new Set(none).size).toBe(1);
    expect(blocks.some((b) => b.type === 'bulleted_list_item' || b.type === 'to_do')).toBe(false);
  });

  it('Arabic text is kept as is', () => {
    const ar = { ...SAMPLE_NOTES_TR, language: 'ar' as const, title: 'تخطيط الإصدار', overview: 'اتفق الفريق على الإصدار يوم الجمعة.' };
    const { title, blocks } = page(sampleView({ notes: { variants: [{ language: 'ar', origin: 'generated', status: 'ready', error: null }] }, finalNotes: [ar] }), 'all', ['notes']);
    expect(title).toBe('تخطيط الإصدار');
    expect(plain(blocks)).toContain('اتفق الفريق على الإصدار يوم الجمعة.');
  });

  it('splits a long entry into 2,000-char rich-text items and every 100 items into a new block', () => {
    const long = 'x'.repeat(2000 * 100 + 5);
    const view = sampleView({ segments: [{ ...sampleView().segments[0]!, text: long, translation: null }] });
    const { blocks } = page(view, 'all', ['transcript']);
    const children = (blocks.at(-1)!.toggle as { children: NotionBlock[] }).children;
    expect(children).toHaveLength(2);
    const items = (b: NotionBlock) => (b.paragraph as { rich_text: Array<{ text: { content: string } }> }).rich_text;
    expect(items(children[0]!)).toHaveLength(100);
    expect(items(children[0]!).every((r) => r.text.content.length <= 2000)).toBe(true);
    expect(items(children[1]!).length).toBeGreaterThan(0);
    expect(plain(children).join('').length).toBe('[00:00:05] '.length + long.length);
  });

  it('transcript-only page has no notes sections; an empty transcript shows the no-speech label', () => {
    const { blocks } = page(sampleView({ segments: [] }), 'all', ['transcript']);
    expect(blocks.map((b) => b.type)).toEqual(['paragraph', 'toggle']);
    expect(plain((blocks[1]!.toggle as { children: NotionBlock[] }).children)).toEqual(['Konuşma yazıya dökülmedi.']);
  });
});

describe('chunkBlocks', () => {
  it('100 blocks are one request, 101 are two', () => {
    expect(chunkBlocks(Array.from({ length: 100 }, (_, i) => para(String(i))))).toHaveLength(1);
    const two = chunkBlocks(Array.from({ length: 101 }, (_, i) => para(String(i))));
    expect(two.map((c) => c.blocks.length)).toEqual([100, 1]);
  });

  it('keeps order across chunks', () => {
    const all = Array.from({ length: 250 }, (_, i) => para(`p${i}`));
    expect(chunkBlocks(all).flatMap((c) => plain(c.blocks))).toEqual(plain(all));
  });

  it('a toggle with ≤100 children stays inline; one with 101+ gets its own chunk and an overflow of the rest in order', () => {
    const small = chunkBlocks([para('a'), toggle(100)]);
    expect(small).toHaveLength(1);
    const big = chunkBlocks([para('a'), toggle(250)]);
    expect(big).toHaveLength(2);
    expect(big[0]!.overflow).toBeUndefined();
    expect(big[1]!.blocks).toHaveLength(1);
    const head = big[1]!.blocks[0]!.toggle as { children: NotionBlock[] };
    expect(head.children).toHaveLength(100);
    expect(big[1]!.overflow!.map((g) => g.length)).toEqual([100, 50]);
    const all = [...head.children, ...big[1]!.overflow!.flat()];
    expect(plain(all)).toEqual(Array.from({ length: 250 }, (_, i) => `x${i}`));
  });

  it('respects the 450 KB budget for top-level blocks and for toggle children (< 500 KB hard limit)', () => {
    const wide = (): NotionBlock => ({
      object: 'block',
      type: 'paragraph',
      paragraph: { rich_text: Array.from({ length: 20 }, () => ({ type: 'text', text: { content: 'ü'.repeat(2000) } })) }, // ~80 KB
    });
    const chunks = chunkBlocks(Array.from({ length: 30 }, wide));
    expect(chunks.length).toBeGreaterThan(5);
    for (const c of chunks) {
      expect(bytes(c.blocks)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
      expect(c.blocks.length).toBeLessThanOrEqual(100);
    }
    expect(chunks.flatMap((c) => c.blocks)).toHaveLength(30);

    const huge = chunkBlocks([bigToggle()]);
    expect(huge[0]!.overflow).toBeDefined();
    for (const c of huge) {
      expect(bytes(c.blocks)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
      for (const g of c.overflow ?? []) expect(bytes(g)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
    }
    const count = (huge[0]!.blocks[0]!.toggle as { children: NotionBlock[] }).children.length + (huge[0]!.overflow ?? []).flat().length;
    expect(count).toBe(100);
  });

  it('the total of nested blocks per request stays ≤ 1,000', () => {
    const chunks = chunkBlocks(Array.from({ length: 30 }, () => toggle(60)));
    for (const c of chunks) expect(c.blocks.reduce((n, b) => n + 1 + (b.toggle as { children: unknown[] }).children.length, 0)).toBeLessThanOrEqual(1000);
    expect(chunks.length).toBeGreaterThan(1);
  });
});

function bigToggle(): NotionBlock {
  const child = (i: number): NotionBlock => ({
    object: 'block',
    type: 'paragraph',
    paragraph: { rich_text: Array.from({ length: 5 }, () => ({ type: 'text', text: { content: `${i}`.padEnd(2000, 'ü') } })) },
  });
  // 100 children × ~20 KB = ~2 MB
  return { object: 'block', type: 'toggle', toggle: { rich_text: [], children: Array.from({ length: 100 }, (_, i) => child(i)) } };
}

describe('control-character payloads (JSON escapes grow 6×)', () => {
  it('a 100 × 2000 "\\u0001" paragraph is split by size: every request < 450 KB, no non-toggle block has a toggle key', () => {
    const nasty = '\u0001'.repeat(2000 * 100);
    const view = sampleView({ segments: [{ ...sampleView().segments[0]!, text: nasty, translation: null }] });
    const { blocks } = page(view, 'all', ['transcript']);
    const chunks = chunkBlocks(blocks);
    for (const c of chunks) {
      expect(bytes(c.blocks)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
      for (const o of c.overflow ?? []) expect(bytes(o)).toBeLessThanOrEqual(MAX_PAYLOAD_BYTES);
      for (const b of c.blocks) if (b.type !== 'toggle') expect(b).not.toHaveProperty('toggle');
    }
    const all = JSON.stringify(blocks);
    expect(all.length).toBeGreaterThan(MAX_PAYLOAD_BYTES);
    expect(chunks.flatMap((c) => c.blocks).length + chunks.flatMap((c) => c.overflow ?? []).length).toBeGreaterThan(0);
  });

  it('an oversized non-toggle block is kept as it is, without a toggle key', () => {
    const wide: NotionBlock = { object: 'block', type: 'paragraph', paragraph: { rich_text: Array.from({ length: 100 }, () => ({ type: 'text', text: { content: '\u0001'.repeat(2000) } })) } };
    const chunks = chunkBlocks([para('a'), wide, para('b')]);
    expect(chunks.flatMap((c) => c.blocks).every((b) => !('toggle' in b))).toBe(true);
    expect(chunks.flatMap((c) => c.blocks)).toHaveLength(3);
  });
});

describe('normalizePageId', () => {
  it('accepts 32 hex with or without dashes and returns the dashed lower-case form', () => {
    expect(normalizePageId('0123456789ABCDEF0123456789abcdef')).toBe('01234567-89ab-cdef-0123-456789abcdef');
    expect(normalizePageId('01234567-89ab-cdef-0123-456789abcdef')).toBe('01234567-89ab-cdef-0123-456789abcdef');
  });
  it.each(['', 'abc', '0123456789abcdef0123456789abcde', '0123456789abcdef0123456789abcdeg', '01234567-89abcdef-0123-456789abcdef0', '../etc'])('rejects %j', (v) => {
    expect(normalizePageId(v)).toBeNull();
  });
});
