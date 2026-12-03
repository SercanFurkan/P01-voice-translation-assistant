import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { strFromU8, unzipSync } from 'fflate';
import { afterEach, describe, expect, it } from 'vitest';
import type { ExportInclude, LanguageCode } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { buildBundle, isExportBundleMetadata, renderTranscriptFiles } from '../src/export/bundle';
import { renderNotesDocument, selectNotes } from '../src/export/notes-md';
import { countWords, splitBlocks } from '../src/export/split';
import { VERSION } from '../src/version';
import { startTestApp } from './helpers/app';
import { FakeNotesGenerator, FakeNotesTranslator, createFakeServices, fakeNotes } from './helpers/fake-services';
import { CapturingSink, FakeStt, tick } from './helpers/fakes';
import { READY_INFO, SAMPLE_LIVE, SAMPLE_NOTES_EN, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const UTC = { timeZone: 'UTC' };
const dir = new URL('./fixtures/export/', import.meta.url);
function golden(name: string, actual: string): void {
  const url = new URL(name, dir);
  if (process.env.UPDATE_GOLDEN === '1') {
    mkdirSync(dir, { recursive: true });
    writeFileSync(url, actual);
  }
  if (!existsSync(url)) throw new Error(`Missing golden file ${name}. Run with UPDATE_GOLDEN=1 to create it, then review it.`);
  expect(actual).toBe(readFileSync(url, 'utf8'));
}

const trEn = () => sampleView({ notes: structuredClone(READY_INFO), finalNotes: [SAMPLE_NOTES_TR, SAMPLE_NOTES_EN] });
const trOnly = () =>
  sampleView({
    config: { ...sampleView().config, notesLanguages: ['tr'] },
    notes: { variants: [READY_INFO.variants[0]!] },
    finalNotes: [SAMPLE_NOTES_TR],
  });

function unzip(view: ReturnType<typeof sampleView>, lang: LanguageCode | 'all' = 'all', include: ExportInclude[] = ['notes', 'transcript'], options = UTC) {
  const files = unzipSync(new Uint8Array(buildBundle(view, { lang, include, preset: 'notebooklm' }, null, options)));
  return { names: Object.keys(files), text: (n: string) => strFromU8(files[n]!), raw: (n: string) => files[n]! };
}

describe('NotebookLM bundle: file list', () => {
  it('tr + en session, lang=all: fixed order', () => {
    expect(unzip(trEn()).names).toEqual(['README.txt', 'metadata.json', 'notes-tr.md', 'notes-en.md', 'transcript-tr.md', 'transcript-en.md']);
  });
  it('tr only notes: one notes file, transcripts still per session language', () => {
    expect(unzip(trOnly()).names).toEqual(['README.txt', 'metadata.json', 'notes-tr.md', 'transcript-tr.md', 'transcript-en.md']);
  });
  it('lang=L: only that language', () => {
    expect(unzip(trEn(), 'en').names).toEqual(['README.txt', 'metadata.json', 'notes-en.md', 'transcript-en.md']);
  });
  it('include controls notes and transcript files', () => {
    expect(unzip(trEn(), 'all', ['notes']).names).toEqual(['README.txt', 'metadata.json', 'notes-tr.md', 'notes-en.md']);
    expect(unzip(trEn(), 'all', ['transcript']).names).toEqual(['README.txt', 'metadata.json', 'transcript-tr.md', 'transcript-en.md']);
  });
  it('draft fallback is included, named by its language and labelled', () => {
    const b = unzip(sampleView({ liveNotes: SAMPLE_LIVE }), 'all', ['notes']);
    expect(b.names).toEqual(['README.txt', 'metadata.json', 'notes-tr.md']);
    expect(b.text('notes-tr.md')).toContain('Taslak (canlı notlar)');
  });
});

describe('NotebookLM bundle: contents', () => {
  it('every text file is UTF-8 without BOM and keeps Turkish characters', () => {
    const b = unzip(trEn());
    for (const n of b.names) {
      const raw = b.raw(n);
      expect([raw[0], raw[1], raw[2]]).not.toEqual([0xef, 0xbb, 0xbf]);
      expect(() => new TextDecoder('utf-8', { fatal: true }).decode(raw)).not.toThrow();
    }
    expect(b.text('transcript-tr.md')).toContain('Merhaba, herkese günaydın.');
  });

  it('notes-<lang>.md is byte-identical to renderNotesDocument for that variant', () => {
    const view = trEn();
    const b = unzip(view);
    for (const lang of ['tr', 'en'] as const) {
      const sel = selectNotes(view, lang)!;
      expect(Buffer.from(b.raw(`notes-${lang}.md`)).equals(Buffer.from(renderNotesDocument(view, sel, UTC), 'utf8'))).toBe(true);
    }
  });

  it('transcript-tr.md / transcript-en.md golden (monolingual, each segment once)', () => {
    const b = unzip(trEn());
    golden('bundle-transcript-tr.md', b.text('transcript-tr.md'));
    golden('bundle-transcript-en.md', b.text('transcript-en.md'));
    const lines = b.text('transcript-en.md').split('\n').filter((l) => l.startsWith('**['));
    expect(lines).toHaveLength(6);
  });

  it('metadata.json passes the type guard and describes the session', () => {
    const meta = JSON.parse(unzip(trEn()).text('metadata.json')) as unknown;
    expect(isExportBundleMetadata(meta)).toBe(true);
    expect(meta).toEqual({
      schemaVersion: 1,
      sessionId: '7f3c9a1b-0000-4000-8000-000000000001',
      startedAt: '2026-11-20T14:03:00.000Z',
      endedAt: '2026-11-20T14:45:10.000Z',
      durationMs: 2_530_000,
      languages: ['tr', 'en'],
      notesLanguages: ['tr', 'en'],
      speakers: [],
      appVersion: VERSION,
    });
    expect(isExportBundleMetadata({ ...(meta as object), schemaVersion: 2 })).toBe(false);
    expect(isExportBundleMetadata({ ...(meta as object), speakers: [1] })).toBe(false);
    expect(isExportBundleMetadata(null)).toBe(false);
  });

  it('speaker names reach metadata and the transcript lines', () => {
    const speakers = { version: 1, speakerName: () => undefined, nameFor: (id: string) => (id === 'seg-000001' ? 'Ayşe' : null) };
    const files = unzipSync(new Uint8Array(buildBundle(trOnly(), { lang: 'all', include: ['transcript'], preset: 'notebooklm' }, speakers, UTC)));
    expect((JSON.parse(strFromU8(files['metadata.json']!)) as { speakers: string[] }).speakers).toEqual(['Ayşe']);
    expect(strFromU8(files['transcript-tr.md']!)).toContain('**[00:00:05] Ayşe (tr)**');
  });

  it('README mentions NotebookLM, the 500,000-word limit, and both languages', () => {
    const r = unzip(trEn()).text('README.txt');
    expect(r).toContain('Add source');
    expect(r).toContain('500,000');
    expect(r).toContain('Kaynak ekle');
    expect(r).toContain('notes-tr.md');
  });

  it('is deterministic: same input, same bytes; every entry\'s DOS date/time equals startedAt', () => {
    const view = trEn();
    const a = buildBundle(view, { lang: 'all', include: ['notes', 'transcript'], preset: 'notebooklm' }, null, UTC);
    const b = buildBundle(trEn(), { lang: 'all', include: ['notes', 'transcript'], preset: 'notebooklm' }, null, UTC);
    expect(a.equals(b)).toBe(true);
    const d = new Date(view.startedAt); // fflate encodes the local time of the Date
    const dosTime = (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1);
    const dosDate = ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate();
    let offset = 0;
    let entries = 0;
    while (a.readUInt32LE(offset) === 0x04034b50) {
      expect(a.readUInt16LE(offset + 10)).toBe(dosTime);
      expect(a.readUInt16LE(offset + 12)).toBe(dosDate);
      offset += 30 + a.readUInt16LE(offset + 26) + a.readUInt16LE(offset + 28) + a.readUInt32LE(offset + 18);
      entries++;
    }
    expect(entries).toBe(6);
  });
});

describe('splitting long transcripts', () => {
  it('splitBlocks splits only between blocks and keeps the header cost in every part', () => {
    const blocks = ['a b c', 'd e f', 'g h i', 'j k l'];
    expect(splitBlocks(blocks, 'hdr', { maxWords: 7, maxBytes: 1e6 })).toEqual([[blocks[0], blocks[1]], [blocks[2], blocks[3]]]);
    expect(splitBlocks(['x y z w'], 'hdr', { maxWords: 2, maxBytes: 1e6 })).toEqual([['x y z w']]); // oversized block alone
    expect(splitBlocks([], 'hdr', { maxWords: 2, maxBytes: 10 })).toEqual([[]]);
    expect(splitBlocks(['äää', 'äää'], '', { maxWords: 100, maxBytes: 9 })).toHaveLength(2); // bytes, not characters
  });

  it('renders -1, -2, ... with "Part n of N" and loses no segment', () => {
    const view = trEn();
    const files = renderTranscriptFiles(view, 'tr', trEnEntries(view), { ...UTC, limits: { maxWords: 45, maxBytes: 1e6 } });
    expect(files.length).toBeGreaterThan(1);
    expect(files.map((f) => f.name)).toEqual(files.map((_, i) => `transcript-tr-${i + 1}.md`));
    files.forEach((f, i) => expect(f.content).toContain(`- Part ${i + 1} of ${files.length}`));
    const all = files.map((f) => f.content).join('\n');
    expect(all.match(/^\*\*\[/gm)).toHaveLength(6);
    for (const f of files) expect(countWords(f.content)).toBeLessThanOrEqual(45); // header cost is counted in every part
  });

  it('no part exceeds maxBytes when every segment fits (separators and final newline counted)', () => {
    const view = trEn();
    const entries = trEnEntries(view);
    const header = renderTranscriptFiles(view, 'tr', [], UTC)[0]!.content;
    const maxBytes = Buffer.byteLength(header, 'utf8') + 160;
    const files = renderTranscriptFiles(view, 'tr', entries, { ...UTC, limits: { maxWords: 1e6, maxBytes } });
    expect(files.length).toBeGreaterThan(1);
    for (const f of files) expect(Buffer.byteLength(f.content, 'utf8')).toBeLessThanOrEqual(maxBytes);
  });

  it('a small transcript is not split and has no Part line', () => {
    const files = renderTranscriptFiles(trEn(), 'tr', trEnEntries(trEn()), UTC);
    expect(files.map((f) => f.name)).toEqual(['transcript-tr.md']);
    expect(files[0]!.content).not.toContain('Part ');
  });
});

import { buildExportDocument } from '../src/export/doc-model';
const trEnEntries = (view: ReturnType<typeof sampleView>) => buildExportDocument(view, { lang: 'tr', include: ['transcript'], timeZone: 'UTC' }).transcript!;

describe('GET /export?format=zip through the real app', () => {
  const apps: RunningApp[] = [];
  afterEach(async () => {
    for (const a of apps.splice(0)) await a.close();
  });

  it('notes-<lang>.md equals the body of GET /notes?format=md&lang=<lang>', async () => {
    const stt = new FakeStt();
    const notes = new FakeNotesGenerator();
    notes.impl = async (req) => fakeNotes({ sessionId: req.sessionId, language: req.language, title: 'Ünlü başlık' });
    const app = await startTestApp({ LIVE_NOTES: 'false' }, createFakeServices({ stt, notes, notesTranslator: new FakeNotesTranslator() }));
    apps.push(app);
    const session = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr', 'en'] }, new CapturingSink());
    stt.current.final('Merhaba dünya.', 'tr', 0, 1000);
    await tick();
    await session.end('user');
    await session.settled();

    const res = await fetch(`${app.url}/api/sessions/${session.id}/export?format=zip`);
    expect(res.status).toBe(200);
    const files = unzipSync(new Uint8Array(await res.arrayBuffer()));
    expect(Object.keys(files)).toEqual(['README.txt', 'metadata.json', 'notes-tr.md', 'notes-en.md', 'transcript-tr.md', 'transcript-en.md']);
    for (const lang of ['tr', 'en']) {
      const md = Buffer.from(await (await fetch(`${app.url}/api/sessions/${session.id}/notes?format=md&lang=${lang}`)).arrayBuffer());
      expect(Buffer.from(files[`notes-${lang}.md`]!).equals(md)).toBe(true);
    }
  });
});
