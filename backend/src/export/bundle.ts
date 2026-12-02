import { LANGUAGES, type ExportBundleMetadata, type ExportInclude, type ExportPreset, type LanguageCode } from '@p01/shared';
import { zipSync, type Zippable } from 'fflate';
import type { SessionView } from '../session/view';
import { VERSION } from '../version';
import { buildExportDocument, type ExportTranscriptEntry, type SpeakerDirectory } from './doc-model';
import { formatDateTime, formatClock, languagePair, type RenderOptions } from './format';
import { renderNotesDocument, selectNotes } from './notes-md';
import { DEFAULT_SPLIT_LIMITS, NOTEBOOKLM_MAX_WORDS_PER_SOURCE, splitBlocks, type SplitLimits } from './split';

export interface BundleRequest {
  lang: LanguageCode | 'all';
  include: readonly ExportInclude[];
  preset: ExportPreset;
}

export interface BundleOptions extends RenderOptions {
  /** Split budget per transcript part; tests pass tiny values. */
  limits?: SplitLimits;
}

const nativeName = (code: LanguageCode): string => LANGUAGES.find((l) => l.code === code)?.nativeName ?? code;
const enc = (text: string): Uint8Array => new TextEncoder().encode(text); // UTF-8, no BOM

export function isExportBundleMetadata(v: unknown): v is ExportBundleMetadata {
  if (typeof v !== 'object' || v === null) return false;
  const m = v as Record<string, unknown>;
  const strings = (x: unknown): boolean => Array.isArray(x) && x.every((i) => typeof i === 'string');
  return (
    m.schemaVersion === 1 &&
    typeof m.sessionId === 'string' &&
    typeof m.startedAt === 'string' &&
    (m.endedAt === null || typeof m.endedAt === 'string') &&
    typeof m.durationMs === 'number' &&
    strings(m.languages) &&
    strings(m.notesLanguages) &&
    strings(m.speakers) &&
    typeof m.appVersion === 'string'
  );
}

/** One segment as Markdown, in the line format of transcript.md (a speaker name, if any, precedes the language marker). */
function entryBlock(e: ExportTranscriptEntry): string {
  const who = e.speaker ? `${e.speaker} ` : '';
  const lines = [`**[${e.time}] ${who}(${e.marker})** ${e.text}`];
  if (e.translation) lines.push(`> **(${e.translation.language})** ${e.translation.text}`);
  return lines.join('\n');
}

function transcriptHeader(view: SessionView, lang: LanguageCode, part: { n: number; total: number } | null, options: RenderOptions): string {
  const lines = [
    `# Meeting transcript (${nativeName(lang)}) — ${formatDateTime(view.startedAt, options.timeZone)}`,
    `- Session: ${view.sessionId}`,
    `- Languages: ${languagePair(view.config)}`,
    `- Duration: ${formatClock(view.durationMs)}`,
  ];
  if (part) lines.push(`- Part ${part.n} of ${part.total}`);
  lines.push('', '## Transcript', '', '');
  return lines.join('\n');
}

/** `transcript-<lang>.md` files (several parts when over budget). */
export function renderTranscriptFiles(
  view: SessionView,
  lang: LanguageCode,
  entries: readonly ExportTranscriptEntry[],
  options: BundleOptions = {},
): Array<{ name: string; content: string }> {
  const blocks = entries.map(entryBlock);
  const groups = splitBlocks(blocks, transcriptHeader(view, lang, { n: 99_999, total: 99_999 }, options), options.limits ?? DEFAULT_SPLIT_LIMITS);
  const total = groups.length;
  return groups.map((group, i) => {
    const part = total > 1 ? { n: i + 1, total } : null;
    // Markdown parts keep transcript.md's English wording on purpose (same file format as GET /transcript); only
    // the HTML and DOCX renderers use the localized labels of the document model.
    const body = group.length === 0 ? '_No speech was transcribed._\n' : group.join('\n\n') + '\n';
    return { name: total > 1 ? `transcript-${lang}-${i + 1}.md` : `transcript-${lang}.md`, content: transcriptHeader(view, lang, part, options) + body };
  });
}

function readme(files: readonly string[]): string {
  return [
    'Minuvo meeting export for NotebookLM',
    '====================================',
    '',
    'How to use (English)',
    '1. Open https://notebooklm.google.com and open or create a notebook.',
    '2. Click "Add source" and upload the .md files of this folder (select them all at once).',
    '3. metadata.json is for reference only, you do not need to upload it.',
    `Each source may hold up to ${NOTEBOOKLM_MAX_WORDS_PER_SOURCE.toLocaleString('en-US')} words. Very long transcripts are therefore split into parts`,
    '(transcript-<lang>-1.md, -2.md, ...). Upload all parts.',
    '',
    'Nasıl kullanılır (Türkçe)',
    '1. https://notebooklm.google.com adresini açın ve bir not defteri açın veya oluşturun.',
    '2. "Kaynak ekle" düğmesine tıklayın ve bu klasördeki .md dosyalarını yükleyin (hepsini birlikte seçebilirsiniz).',
    '3. metadata.json yalnızca bilgi içindir, yüklemeniz gerekmez.',
    `Her kaynak en fazla ${NOTEBOOKLM_MAX_WORDS_PER_SOURCE.toLocaleString('tr-TR')} kelime içerebilir. Çok uzun dökümler bu yüzden parçalara bölünür`,
    '(transcript-<dil>-1.md, -2.md, ...). Tüm parçaları yükleyin.',
    '',
    'Files / Dosyalar',
    ...files.map((f) => `- ${f}`),
    '',
  ].join('\n');
}

/** The NotebookLM ZIP (ARCHITECTURE §13.5): README.txt, metadata.json, notes-*.md, transcript-*.md. Deterministic. */
export function buildBundle(view: SessionView, req: BundleRequest, speakers: SpeakerDirectory | null = null, options: BundleOptions = {}): Buffer {
  const files: Array<{ name: string; content: string }> = [];

  const notesLanguages: LanguageCode[] = [];
  if (req.include.includes('notes')) {
    const selection = selectNotes(view, req.lang);
    for (const n of selection?.notes ?? []) {
      notesLanguages.push(n.language);
      files.push({ name: `notes-${n.language}.md`, content: renderNotesDocument(view, { notes: [n], draft: selection!.draft }, options) });
    }
  }

  const languages = [...new Set<LanguageCode>([view.config.sourceLanguage, view.config.targetLanguage])];
  if (req.include.includes('transcript')) {
    for (const lang of req.lang === 'all' ? languages : [req.lang]) {
      const doc = buildExportDocument(view, { lang, include: ['transcript'], speakers, ...(options.timeZone ? { timeZone: options.timeZone } : {}) });
      files.push(...renderTranscriptFiles(view, lang, doc.transcript ?? [], options));
    }
  }

  const names: string[] = [];
  for (const seg of view.segments) {
    const name = speakers?.nameFor(seg.id);
    if (name && !names.includes(name)) names.push(name);
  }

  const metadata: ExportBundleMetadata = {
    schemaVersion: 1,
    sessionId: view.sessionId,
    startedAt: new Date(view.startedAt).toISOString(),
    endedAt: view.endedAt === null ? null : new Date(view.endedAt).toISOString(),
    durationMs: view.durationMs,
    languages,
    notesLanguages,
    speakers: names,
    appVersion: VERSION,
  };

  const all = [
    { name: 'README.txt', content: readme(['metadata.json', ...files.map((f) => f.name)]) },
    { name: 'metadata.json', content: JSON.stringify(metadata, null, 2) + '\n' },
    ...files,
  ];
  const mtime = new Date(view.startedAt);
  const zippable: Zippable = {};
  for (const f of all) zippable[f.name] = [enc(f.content), { mtime, level: 6 }];
  return Buffer.from(zipSync(zippable));
}
