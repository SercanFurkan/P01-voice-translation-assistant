/**
 * NotebookLM source limits, verified 2026-12-02 from the official help pages
 * https://support.google.com/notebooklm/answer/16215270 ("Add or discover new sources for your notebook") and
 * https://support.google.com/notebooklm/answer/16269187 (FAQ):
 *   - each source may hold up to 500,000 words,
 *   - an uploaded file may be up to 200 MB.
 */
export const NOTEBOOKLM_MAX_WORDS_PER_SOURCE = 500_000;
export const NOTEBOOKLM_MAX_FILE_BYTES = 200 * 1024 * 1024;

export interface SplitLimits {
  maxWords: number;
  maxBytes: number;
}

/** Budget of one transcript part: 450,000 words (10% margin under the 500,000-word limit) and 50 MB of UTF-8. */
export const DEFAULT_SPLIT_LIMITS: SplitLimits = { maxWords: 450_000, maxBytes: 50 * 1024 * 1024 };

export const countWords = (text: string): number => (text.match(/\S+/g) ?? []).length;

/**
 * Groups `blocks` (one per segment, possibly multi-line) into parts that each stay within the limits,
 * counting `overhead` (the part header) in every part. Splits only between blocks; a block that alone exceeds
 * the budget gets a part of its own. Always returns at least one part (possibly empty).
 */
export function splitBlocks(blocks: readonly string[], overhead: string, limits: SplitLimits): string[][] {
  const baseWords = countWords(overhead);
  // Parts are written as header + blocks joined by a blank line + a final newline: count 2 bytes per block
  // (separator, conservative for the first one) and 1 for the final newline.
  const baseBytes = Buffer.byteLength(overhead, 'utf8') + 1;
  const parts: string[][] = [[]];
  let words = baseWords;
  let bytes = baseBytes;
  for (const block of blocks) {
    const w = countWords(block);
    const b = Buffer.byteLength(block, 'utf8') + 2;
    const current = parts[parts.length - 1]!;
    if (current.length > 0 && (words + w > limits.maxWords || bytes + b > limits.maxBytes)) {
      parts.push([]);
      words = baseWords;
      bytes = baseBytes;
    }
    parts[parts.length - 1]!.push(block);
    words += w;
    bytes += b;
  }
  return parts;
}
