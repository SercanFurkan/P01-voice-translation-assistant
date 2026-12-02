import type { ExportInclude, ExportPreset, LanguageCode } from '@p01/shared';
import type { SessionView } from '../session/view';

export interface BundleRequest {
  lang: LanguageCode | 'all';
  include: readonly ExportInclude[];
  preset: ExportPreset;
}

/** Placeholder; replaced by the real NotebookLM bundle in a later step. */
export function buildBundle(_view: SessionView, _req: BundleRequest): Buffer {
  return Buffer.from('PK-zip-stub');
}
