import type { ExportFormat, ExportInclude, ExportPreset, LanguageCode } from '@p01/shared';
import { AppError } from '../errors';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import { buildBundle } from './bundle';
import { ExportCache, cacheKey, notesVersion, speakersVersion, type CacheKeyParts } from './cache';
import { buildDocx } from './docx';
import { buildExportDocument, type ExportDocument, type SpeakerDirectory } from './doc-model';
import { renderExportHtml } from './html/render';
import { UnavailablePdfRenderer, type PdfRenderer } from './pdf-renderer';

export const EXPORT_CONTENT_TYPES: Record<ExportFormat, string> = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  zip: 'application/zip',
};

/** A validated export request; `include` is canonical (sorted, no duplicates). */
export interface ExportRequest {
  format: ExportFormat;
  lang: LanguageCode | 'all';
  include: readonly ExportInclude[];
  preset: ExportPreset | null;
}

export interface ExportBuilders {
  docx(doc: ExportDocument): Promise<Buffer> | Buffer;
  zip(view: SessionView, req: ExportRequest & { preset: ExportPreset }, speakers: SpeakerDirectory | null): Promise<Buffer> | Buffer;
}

export interface ExportServiceOptions {
  log: Logger;
  pdfRenderTimeoutMs: number;
  renderer?: PdfRenderer;
  builders?: Partial<ExportBuilders>;
  cache?: ExportCache;
  /** Font `@font-face` CSS for the PDF HTML; loaded lazily by the real renderer wiring. */
  fontCss?: () => string | Promise<string>;
}

export interface ExportResult {
  body: Buffer;
  contentType: string;
  cacheHit: boolean;
}

const CACHEABLE_STATES: ReadonlySet<string> = new Set(['ended', 'failed']);

export class ExportService {
  readonly cache: ExportCache;
  private readonly renderer: PdfRenderer;
  private readonly builders: ExportBuilders;

  constructor(private readonly options: ExportServiceOptions) {
    this.cache = options.cache ?? new ExportCache();
    this.renderer = options.renderer ?? new UnavailablePdfRenderer();
    this.builders = {
      docx: options.builders?.docx ?? buildDocx,
      zip: options.builders?.zip ?? ((view, req, speakers) => buildBundle(view, req, speakers)),
    };
  }

  async export(view: SessionView, req: ExportRequest, speakers: SpeakerDirectory | null = null): Promise<ExportResult> {
    const parts: CacheKeyParts = {
      sessionId: view.sessionId,
      format: req.format,
      lang: req.lang,
      include: req.include,
      preset: req.preset,
      notesVersion: notesVersion(view),
      speakersVersion: speakersVersion(speakers),
    };
    const key = cacheKey(parts);
    const cacheable = CACHEABLE_STATES.has(view.state);
    this.cache.evictStale(view.sessionId, parts.notesVersion, parts.speakersVersion);
    if (cacheable) {
      const hit = this.cache.get(key);
      if (hit) return { body: hit, contentType: EXPORT_CONTENT_TYPES[req.format], cacheHit: true };
    }
    const body = await this.build(view, req, speakers);
    if (cacheable) this.cache.set(key, parts, body);
    return { body, contentType: EXPORT_CONTENT_TYPES[req.format], cacheHit: false };
  }

  private async build(view: SessionView, req: ExportRequest, speakers: SpeakerDirectory | null): Promise<Buffer> {
    if (req.format === 'zip') return this.builders.zip(view, { ...req, preset: 'notebooklm' }, speakers);
    const doc = buildExportDocument(view, { lang: req.lang, include: req.include, speakers });
    if (req.format === 'docx') return this.builders.docx(doc);
    const fontCss = (await this.options.fontCss?.()) ?? '';
    return this.renderPdf(renderExportHtml(doc, { fontCss }));
  }

  /** Runs the renderer under PDF_RENDER_TIMEOUT_MS; on timeout aborts it and answers retryable 503. */
  private async renderPdf(html: string): Promise<Buffer> {
    const controller = new AbortController();
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new AppError('INTERNAL_ERROR', 'PDF rendering timed out. Please try again.', true));
      }, this.options.pdfRenderTimeoutMs);
    });
    const render = this.renderer.render(html, controller.signal);
    render.catch(() => {}); // a late rejection after the timeout must not be unhandled
    try {
      return await Promise.race([render, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
