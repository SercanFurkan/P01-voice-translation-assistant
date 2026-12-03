import type { ExportDocument, ExportNoteItem, ExportNotesBlock, ExportTranscriptEntry } from '../../export/doc-model';

/** Notion limits (developers.notion.com/reference/request-limits), ARCHITECTURE §18.6. */
export const MAX_TEXT_CHARS = 2000;
export const MAX_RICH_TEXT_ITEMS = 100;
export const MAX_CHILDREN_PER_REQUEST = 100;
export const MAX_BLOCKS_PER_REQUEST = 1000;
/** Real limit is 500 KB; chunks stay below this budget. */
export const MAX_PAYLOAD_BYTES = 450 * 1024;
/** A single text block stays well below the payload budget (room for its siblings and the request envelope). */
export const MAX_BLOCK_BYTES = 200 * 1024;

export interface NotionRichText {
  type: 'text';
  text: { content: string };
}

/** A Notion block object as sent to the API. `children` of a toggle live under `toggle.children`. */
export interface NotionBlock {
  object: 'block';
  type: 'paragraph' | 'heading_1' | 'heading_2' | 'bulleted_list_item' | 'to_do' | 'toggle';
  [key: string]: unknown;
}

export interface NotionPage {
  title: string;
  blocks: NotionBlock[];
}

/** Splits at `max` UTF-16 units, never inside a surrogate pair (so every part is also ≤ max code points). */
export function splitText(text: string, max = MAX_TEXT_CHARS): string[] {
  if (text === '') return [];
  const parts: string[] = [];
  let i = 0;
  while (i < text.length) {
    let end = Math.min(i + max, text.length);
    if (end < text.length) {
      const last = text.charCodeAt(end - 1);
      if (last >= 0xd800 && last <= 0xdbff) end--; // high surrogate would be cut from its low half
    }
    parts.push(text.slice(i, end));
    i = end;
  }
  return parts;
}

const richText = (parts: string[]): NotionRichText[] => parts.map((content) => ({ type: 'text', text: { content } }));

type TextBlockType = 'paragraph' | 'heading_1' | 'heading_2' | 'bulleted_list_item' | 'to_do';

/**
 * One logical text → one or more blocks: rich text is split at 2,000 chars, and every 100 rich-text items continue in
 * a new block of the same type. Empty text gives one block with an empty rich_text array.
 */
function textBlocks(type: TextBlockType, text: string, extra: Record<string, unknown> = {}): NotionBlock[] {
  const parts = splitText(text);
  const groups: string[][] = [];
  // A new block starts every 100 rich-text items or when the serialized text would exceed the payload budget
  // (JSON escapes make control characters up to 6 bytes each).
  let group: string[] = [];
  let bytes = 0;
  for (const part of parts) {
    const size = Buffer.byteLength(JSON.stringify(part), 'utf8') + 40;
    if (group.length > 0 && (group.length >= MAX_RICH_TEXT_ITEMS || bytes + size > MAX_BLOCK_BYTES)) {
      groups.push(group);
      group = [];
      bytes = 0;
    }
    group.push(part);
    bytes += size;
  }
  if (group.length > 0) groups.push(group);
  if (groups.length === 0) groups.push([]);
  return groups.map((g) => ({ object: 'block', type, [type]: { rich_text: richText(g), ...extra } }));
}

const noneText = (b: ExportNotesBlock): string => b.labels.noneMd.replace(/_/g, '');

function noteItemText(i: ExportNoteItem): string {
  return i.time ? `${i.text} [${i.time}]` : i.text;
}

function notesBlocks(b: ExportNotesBlock, index: number): NotionBlock[] {
  const l = b.labels;
  const none = noneText(b);
  const out: NotionBlock[] = [];
  if (index > 0) out.push(...textBlocks('heading_1', b.title));
  out.push(...textBlocks('paragraph', b.metaParts.join(' · ')));
  out.push(...textBlocks('heading_2', l.overview), ...textBlocks('paragraph', b.overview === '' ? none : b.overview));
  const bullets = (label: string, items: readonly ExportNoteItem[]): void => {
    out.push(...textBlocks('heading_2', label));
    if (items.length === 0) out.push(...textBlocks('paragraph', none));
    for (const i of items) out.push(...textBlocks('bulleted_list_item', noteItemText(i)));
  };
  bullets(l.keyPoints, b.keyPoints);
  bullets(l.decisions, b.decisions);
  out.push(...textBlocks('heading_2', l.actionItems));
  if (b.actionItems.length === 0) out.push(...textBlocks('paragraph', none));
  for (const a of b.actionItems) out.push(...textBlocks('to_do', `${a.owner} — ${a.task} — ${a.due}`, { checked: false }));
  bullets(l.openQuestions, b.openQuestions);
  return out;
}

function entryText(e: ExportTranscriptEntry): string {
  const head = `[${e.time}] ${e.speaker ? `${e.speaker}: ` : ''}${e.text}`;
  return e.translation ? `${head}\n(${e.translation.language}) ${e.translation.text}` : head;
}

/**
 * The Notion page of an export document (pure). The transcript, when included, is one `toggle` block whose children
 * are one paragraph per entry. Key moments (issue #10) are not in the document model yet. TODO(#10)
 */
export function buildNotionBlocks(doc: ExportDocument): NotionPage {
  const blocks: NotionBlock[] = [...textBlocks('paragraph', doc.metaParts.join(' · '))];
  doc.notes.forEach((b, i) => blocks.push(...notesBlocks(b, i)));
  if (doc.transcript) {
    const entries = doc.transcript;
    const children = entries.length === 0 ? textBlocks('paragraph', doc.labels.noSpeech) : entries.flatMap((e) => textBlocks('paragraph', entryText(e)));
    const [head] = textBlocks('paragraph', doc.labels.transcriptHeading);
    const heading = (head!.paragraph as { rich_text: NotionRichText[] }).rich_text;
    blocks.push({ object: 'block', type: 'toggle', toggle: { rich_text: heading, children } });
  }
  return { title: splitText(doc.title)[0] ?? '', blocks };
}

/** One request worth of top-level blocks. `overflow`: the only block is a toggle whose remaining children follow. */
export interface BlockChunk {
  blocks: NotionBlock[];
  /** Remaining children of the toggle in `blocks[0]` (each ≤ the limits), to append to the toggle id in order. */
  overflow?: NotionBlock[][];
}

const toggleChildren = (b: NotionBlock): NotionBlock[] => ((b.toggle as { children?: NotionBlock[] } | undefined)?.children ?? []);
const bytesOf = (b: NotionBlock): number => Buffer.byteLength(JSON.stringify(b), 'utf8');
const countOf = (b: NotionBlock): number => 1 + toggleChildren(b).length;

/** Groups blocks by count and serialized size (shared by top-level lists and toggle children). */
function groupBlocks(blocks: NotionBlock[], maxCount: number, maxBytes: number): NotionBlock[][] {
  const groups: NotionBlock[][] = [];
  let current: NotionBlock[] = [];
  let bytes = 0;
  for (const b of blocks) {
    const size = bytesOf(b);
    if (current.length > 0 && (current.length >= maxCount || bytes + size > maxBytes)) {
      groups.push(current);
      current = [];
      bytes = 0;
    }
    current.push(b);
    bytes += size;
  }
  if (current.length > 0) groups.push(current);
  return groups;
}

/**
 * Splits the page blocks into requests: ≤ 100 top-level blocks, ≤ 1,000 blocks including nested children and
 * ≤ 450 KB serialized per request. A toggle that does not fit alone (too many children or too large) gets its own
 * chunk with its first children and the rest in `overflow`.
 */
export function chunkBlocks(blocks: NotionBlock[], limits: { maxBytes?: number } = {}): BlockChunk[] {
  const maxBytes = limits.maxBytes ?? MAX_PAYLOAD_BYTES;
  const chunks: BlockChunk[] = [];
  let current: NotionBlock[] = [];
  let bytes = 0;
  let count = 0;
  const flush = (): void => {
    if (current.length > 0) chunks.push({ blocks: current });
    current = [];
    bytes = 0;
    count = 0;
  };
  for (const b of blocks) {
    const size = bytesOf(b);
    const n = countOf(b);
    const children = toggleChildren(b);
    const oversized = children.length > MAX_CHILDREN_PER_REQUEST || n > MAX_BLOCKS_PER_REQUEST || size > maxBytes;
    if (oversized && b.type === 'toggle') {
      flush();
      // The toggle's own text is tiny; the children are batched so that the toggle with its first batch fits.
      const [first = [], ...rest] = groupBlocks(children, MAX_CHILDREN_PER_REQUEST, maxBytes);
      const head: NotionBlock = { ...b, toggle: { ...(b.toggle as object), children: first } };
      chunks.push(rest.length > 0 ? { blocks: [head], overflow: rest } : { blocks: [head] });
      continue;
    }
    if (current.length > 0 && (current.length >= MAX_CHILDREN_PER_REQUEST || count + n > MAX_BLOCKS_PER_REQUEST || bytes + size > maxBytes)) flush();
    current.push(b);
    bytes += size;
    count += n;
  }
  flush();
  return chunks;
}
