import type { LanguageCode } from '@p01/shared';
import type { ExportDocument, ExportNoteItem, ExportNotesBlock, ExportTranscriptEntry } from '../doc-model';
import { escapeHtml as esc } from './escape';
import { BASE_CSS } from './styles';

export interface RenderHtmlOptions {
  /** `@font-face` CSS (data: URIs). Goldens render without it. */
  fontCss?: string;
}

/** No script, no network: only inline styles, data: fonts and data: images (ARCHITECTURE §13.6). */
export const CSP = "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:";

const TRANSCRIPT_WORD: Partial<Record<LanguageCode, string>> = { tr: 'Transkript', en: 'Transcript' };
const NO_SPEECH: Partial<Record<LanguageCode, string>> = { tr: 'Konuşma yazıya dökülmedi.', en: 'No speech was transcribed.' };

/** `lang="x" dir="y"` attributes (lang omitted when unknown). */
const langDir = (language: LanguageCode | null, dir: string): string =>
  `${language ? `lang="${esc(language)}" ` : ''}dir="${esc(dir)}"`;

function items(list: readonly ExportNoteItem[], none: string): string {
  if (list.length === 0) return `<p class="none">${esc(none)}</p>`;
  const li = list.map((i) => `<li>${esc(i.text)}${i.time ? ` <span class="time">${esc(i.time)}</span>` : ''}</li>`);
  return `<ul>\n${li.join('\n')}\n</ul>`;
}

function notesBlock(b: ExportNotesBlock, index: number): string {
  const l = b.labels;
  const none = l.noneMd.replace(/_/g, '');
  const out: string[] = [`<section class="notes" ${langDir(b.language, b.dir)}>`];
  if (index > 0) out.push(`<h2>${esc(b.title)}</h2>`);
  const meta = b.metaParts.map((p, i) => (b.draft && i === b.metaParts.length - 1 ? `<span class="draft">${esc(p)}</span>` : esc(p)));
  out.push(`<p class="meta">${meta.join(' · ')}</p>`);
  out.push(`<h3>${esc(l.overview)}</h3>`, b.overview === '' ? `<p class="none">${esc(none)}</p>` : `<p>${esc(b.overview).replace(/\n/g, '<br>')}</p>`);
  out.push(`<h3>${esc(l.keyPoints)}</h3>`, items(b.keyPoints, none));
  out.push(`<h3>${esc(l.decisions)}</h3>`, items(b.decisions, none));
  out.push(`<h3>${esc(l.actionItems)}</h3>`);
  if (b.actionItems.length === 0) out.push(`<p class="none">${esc(none)}</p>`);
  else {
    out.push('<table>', `<tr><th>${esc(l.owner)}</th><th>${esc(l.task)}</th><th>${esc(l.due)}</th><th>${esc(l.saidAt)}</th></tr>`);
    for (const a of b.actionItems) {
      out.push(`<tr><td>${esc(a.owner)}</td><td>${esc(a.task)}</td><td>${esc(a.due)}</td><td class="time">${esc(a.time ?? '')}</td></tr>`);
    }
    out.push('</table>');
  }
  out.push(`<h3>${esc(l.openQuestions)}</h3>`, items(b.openQuestions, none));
  out.push('</section>');
  return out.join('\n');
}

function entry(e: ExportTranscriptEntry): string {
  const head = [`<span class="time">[${esc(e.time)}]</span>`, `<span class="marker">(${esc(e.marker)})</span>`];
  if (e.speaker) head.splice(1, 0, `<span class="speaker">${esc(e.speaker)}:</span>`);
  const out = [`<div class="entry">`, `<div ${langDir(e.language, e.dir)}>${head.join(' ')} ${esc(e.text)}</div>`];
  if (e.translation) {
    out.push(
      `<div class="translation" ${langDir(e.translation.language, e.translation.dir)}><span class="marker">(${esc(e.translation.language)})</span> ${esc(e.translation.text)}</div>`,
    );
  }
  out.push('</div>');
  return out.join('\n');
}

function transcriptSection(doc: ExportDocument, entries: readonly ExportTranscriptEntry[]): string {
  const out = [`<section class="transcript">`, `<h2>${esc(TRANSCRIPT_WORD[doc.language] ?? 'Transcript')}</h2>`];
  if (doc.speakers.length > 0) out.push(`<p class="meta">${esc(doc.speakers.join(', '))}</p>`);
  if (entries.length === 0) out.push(`<p class="none">${esc(NO_SPEECH[doc.language] ?? 'No speech was transcribed.')}</p>`);
  out.push(...entries.map(entry), '</section>');
  return out.join('\n');
}

/** Complete, self-contained HTML document for the PDF renderer (and, later, issue #8). */
export function renderExportHtml(doc: ExportDocument, options: RenderHtmlOptions = {}): string {
  const body: string[] = [`<header>`, `<h1>${esc(doc.title)}</h1>`, `<p class="meta">${doc.metaParts.map(esc).join(' · ')}</p>`, `</header>`];
  doc.notes.forEach((b, i) => body.push(notesBlock(b, i)));
  if (doc.transcript) body.push(transcriptSection(doc, doc.transcript));
  return [
    '<!DOCTYPE html>',
    `<html lang="${esc(doc.language)}" dir="${esc(doc.dir)}">`,
    '<head>',
    '<meta charset="utf-8">',
    `<meta http-equiv="Content-Security-Policy" content="${esc(CSP)}">`,
    `<title>${esc(doc.title)}</title>`,
    `<style>${options.fontCss ?? ''}${BASE_CSS}</style>`,
    '</head>',
    '<body>',
    ...body,
    '</body>',
    '</html>',
    '',
  ].join('\n');
}
