import {
  AlignmentType,
  Document,
  HeadingLevel,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
  type ParagraphChild,
} from 'docx';
import type { ExportDocument, ExportNoteItem, ExportNotesBlock, ExportTranscriptEntry, TextDir } from './doc-model';

type Child = Paragraph | Table;
type Run = { text: string; break?: number; bold?: boolean; italics?: boolean; color?: string; size?: number };

/** A paragraph in the given direction: RTL paragraphs get `<w:bidi/>`, their runs `<w:rtl/>`. */
function para(dir: TextDir, runs: Run[], extra: Partial<ConstructorParameters<typeof Paragraph>[0] & object> = {}): Paragraph {
  const rtl = dir === 'rtl';
  const children: ParagraphChild[] = runs.map(
    (r) => new TextRun({ text: r.text, break: r.break, bold: r.bold, italics: r.italics, color: r.color, size: r.size, rightToLeft: rtl, ...(rtl ? { font: { name: 'Noto Naskh Arabic' } } : {}) }),
  );
  return new Paragraph({ ...extra, children, ...(rtl ? { bidirectional: true, alignment: AlignmentType.START } : {}) });
}

const heading = (dir: TextDir, text: string, level: (typeof HeadingLevel)[keyof typeof HeadingLevel]): Paragraph => para(dir, [{ text }], { heading: level });

function bullets(dir: TextDir, items: readonly ExportNoteItem[], none: string): Paragraph[] {
  if (items.length === 0) return [para(dir, [{ text: none, italics: true, color: '777777' }])];
  return items.map((i) =>
    para(dir, [{ text: i.text }, ...(i.time ? [{ text: ` ${i.time}`, color: '666666', size: 17 }] : [])], { bullet: { level: 0 } }),
  );
}

const cell = (dir: TextDir, text: string, bold = false): TableCell =>
  new TableCell({ children: [para(dir, [{ text, bold }])] });

function notesBlock(b: ExportNotesBlock, index: number): Child[] {
  const l = b.labels;
  const none = l.noneMd.replace(/_/g, '');
  const out: Child[] = [];
  if (index > 0) out.push(heading(b.dir, b.title, HeadingLevel.HEADING_2));
  out.push(para(b.dir, [{ text: b.metaParts.join(' · '), color: '555555', size: 18 }]));
  out.push(heading(b.dir, l.overview, HeadingLevel.HEADING_3));
  // One run per line: a literal "\n" inside a run would not break the line in Word.
  const overviewRuns: Run[] =
    b.overview === ''
      ? [{ text: none, italics: true }]
      : b.overview.split(/\r?\n/).map((line, i) => ({ text: line.trim(), ...(i > 0 ? { break: 1 } : {}) }));
  out.push(para(b.dir, overviewRuns));
  out.push(heading(b.dir, l.keyPoints, HeadingLevel.HEADING_3), ...bullets(b.dir, b.keyPoints, none));
  out.push(heading(b.dir, l.decisions, HeadingLevel.HEADING_3), ...bullets(b.dir, b.decisions, none));
  out.push(heading(b.dir, l.actionItems, HeadingLevel.HEADING_3));
  if (b.actionItems.length === 0) out.push(para(b.dir, [{ text: none, italics: true }]));
  else {
    const header = new TableRow({ tableHeader: true, children: [l.owner, l.task, l.due, l.saidAt].map((t) => cell(b.dir, t, true)) });
    const rows = b.actionItems.map((a) => new TableRow({ children: [a.owner, a.task, a.due, a.time ?? ''].map((t) => cell(b.dir, t)) }));
    out.push(new Table({ width: { size: 100, type: WidthType.PERCENTAGE }, visuallyRightToLeft: b.dir === 'rtl', rows: [header, ...rows] }));
    out.push(new Paragraph({}));
  }
  out.push(heading(b.dir, l.openQuestions, HeadingLevel.HEADING_3), ...bullets(b.dir, b.openQuestions, none));
  return out;
}

function entry(e: ExportTranscriptEntry): Paragraph[] {
  const runs: Run[] = [{ text: `[${e.time}] `, color: '666666', size: 17 }];
  if (e.speaker) runs.push({ text: `${e.speaker}: `, bold: true });
  runs.push({ text: `(${e.marker}) `, bold: true }, { text: e.text });
  const out = [para(e.dir, runs)];
  if (e.translation) {
    out.push(
      para(e.translation.dir, [{ text: `(${e.translation.language}) `, bold: true }, { text: e.translation.text }], {
        indent: { start: 400 },
      }),
    );
  }
  return out;
}

/** DOCX from the export document model (ARCHITECTURE §13). */
export async function buildDocx(doc: ExportDocument): Promise<Buffer> {
  const children: Child[] = [
    heading(doc.dir, doc.title, HeadingLevel.HEADING_1),
    para(doc.dir, [{ text: doc.metaParts.join(' · '), color: '555555', size: 18 }]),
  ];
  doc.notes.forEach((b, i) => children.push(...notesBlock(b, i)));
  if (doc.transcript) {
    children.push(heading(doc.dir, doc.labels.transcriptHeading, HeadingLevel.HEADING_2));
    if (doc.speakers.length > 0) children.push(para(doc.dir, [{ text: doc.speakers.join(', '), color: '555555', size: 18 }]));
    if (doc.transcript.length === 0) children.push(para(doc.dir, [{ text: doc.labels.noSpeech, italics: true }]));
    for (const e of doc.transcript) children.push(...entry(e));
  }
  const document = new Document({
    creator: 'Minuvo',
    title: doc.title,
    styles: { default: { document: { run: { font: 'Noto Sans', size: 21 } } } },
    sections: [{ children }],
  });
  return Buffer.from(await Packer.toBuffer(document));
}
