import type { ExportFormat, ExportInclude, ExportPreset, LanguageCode } from '@p01/shared';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import { buildBundle } from './bundle';
import { ExportCache, cacheKey, notesVersion, speakersVersion, type CacheKeyParts } from './cache';
import { buildDocx } from './docx';
import { buildExportDocument, type ExportDocument, type SpeakerDirectory } from './doc-model';
import { renderExportHtml } from './html/render';
import { PdfTimeoutError, UnavailablePdfRenderer, type PdfRenderer } from './pdf-renderer';
import { RenderQueue } from './pdf/queue';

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
  /** Parallel PDF renders (default 2). */
  pdfConcurrency?: number;
  /** Jobs allowed to wait for a render slot (default 8); more are rejected at once. */
  pdfMaxWaiting?: number;
  /** Font `@font-face` CSS for the PDF HTML; loaded lazily by the real renderer wiring. */
  fontCss?: () => string | Promise<string>;
}

export interface ExportResult {
  body: Buffer;
  contentType: string;
  cacheHit: boolean;
}

/** Each render is a separate Chromium (~100 MB RAM): concurrency bounds memory, the waiting list bounds queued HTML. */
export const PDF_CONCURRENCY = 2;
export const PDF_MAX_WAITING = 8;

const CACHEABLE_STATES: ReadonlySet<string> = new Set(['ended', 'failed']);

export class ExportService {
  readonly cache: ExportCache;
  private readonly renderer: PdfRenderer;
  private readonly pdfQueue: RenderQueue;
  private readonly inflight = new Map<string, Promise<Buffer>>();
  private readonly builders: ExportBuilders;

  constructor(private readonly options: ExportServiceOptions) {
    this.cache = options.cache ?? new ExportCache();
    this.pdfQueue = new RenderQueue(options.pdfConcurrency ?? PDF_CONCURRENCY, options.pdfMaxWaiting ?? PDF_MAX_WAITING);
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
    const contentType = EXPORT_CONTENT_TYPES[req.format];
    this.cache.evictStale(view.sessionId, parts.notesVersion, parts.speakersVersion);
    if (!cacheable) return { body: await this.build(view, req, speakers), contentType, cacheHit: false };

    const hit = this.cache.get(key);
    if (hit) return { body: hit, contentType, cacheHit: true };
    // Identical requests that arrive while one is being built share its result (failures are not cached).
    const pending = this.inflight.get(key);
    if (pending) return { body: await pending, contentType, cacheHit: false };
    const job = this.build(view, req, speakers).then((body) => {
      this.cache.set(key, parts, body);
      return body;
    });
    this.inflight.set(key, job);
    try {
      return { body: await job, contentType, cacheHit: false };
    } finally {
      this.inflight.delete(key);
    }
  }

  private async build(view: SessionView, req: ExportRequest, speakers: SpeakerDirectory | null): Promise<Buffer> {
    if (req.format === 'zip') return this.builders.zip(view, { ...req, preset: 'notebooklm' }, speakers);
    const doc = buildExportDocument(view, { lang: req.lang, include: req.include, speakers });
    if (req.format === 'docx') return this.builders.docx(doc);
    // The HTML (with ~360 KB of inlined fonts) is only built once the job owns a render slot.
    return this.renderPdf(async () => renderExportHtml(doc, { fontCss: (await this.options.fontCss?.()) ?? '' }));
  }

  /**
   * Queues the render and runs it under PDF_RENDER_TIMEOUT_MS, counted from now (queue entry). On timeout the
   * signal aborts the renderer (or the queued job) and the caller gets a retryable error.
   */
  private async renderPdf(buildHtml: () => Promise<string>): Promise<Buffer> {
    const controller = new AbortController();
    const deadline = Date.now() + this.options.pdfRenderTimeoutMs;
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        controller.abort();
        reject(new PdfTimeoutError());
      }, this.options.pdfRenderTimeoutMs);
    });
    const job = this.pdfQueue.run(
      async () => this.renderer.render(await buildHtml(), controller.signal, { timeoutMs: Math.max(1, deadline - Date.now()) }),
      controller.signal,
    );
    job.catch(() => {}); // a late rejection after the timeout must not be unhandled
    try {
      return await Promise.race([job, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}
