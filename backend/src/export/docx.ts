import type { ExportDocument } from './doc-model';

/** Placeholder; replaced by the real DOCX builder in a later step. */
export function buildDocx(_doc: ExportDocument): Promise<Buffer> {
  return Promise.resolve(Buffer.from('PK-docx-stub'));
}
