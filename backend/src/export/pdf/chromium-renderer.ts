import { chromium } from 'playwright-core';
import type { PdfRenderer } from '../pdf-renderer';
import { PdfUnavailableError } from '../pdf-renderer';
import { resolveChromiumPath } from './chromium-path';
import { RenderQueue } from './queue';

export interface ChromiumRendererOptions {
  /** PDF_CHROMIUM_PATH. */
  executablePath?: string | null;
  /** PDF_CHROMIUM_SANDBOX (default true). */
  sandbox?: boolean;
  /** Parallel renders, each one a separate browser (~100 MB RAM). */
  concurrency?: number;
}

/**
 * Headless Chromium renderer (ARCHITECTURE §13.6). Fully offline: JavaScript off, network off, every request aborted.
 * One browser per render, always closed in `finally` (which also removes Playwright's temporary profile).
 */
export class ChromiumPdfRenderer implements PdfRenderer {
  private readonly queue: RenderQueue;
  private resolved: { path: string | null } | null = null;

  constructor(private readonly options: ChromiumRendererOptions = {}) {
    this.queue = new RenderQueue(options.concurrency ?? 2);
  }

  /** Path of the Chromium binary, or null when none is installed (resolved once, lazily). */
  get executablePath(): string | null {
    this.resolved ??= {
      path: resolveChromiumPath({ configured: this.options.executablePath ?? null, playwrightPath: () => chromium.executablePath() }),
    };
    return this.resolved.path;
  }

  render(html: string, signal: AbortSignal): Promise<Buffer> {
    const executablePath = this.executablePath;
    if (executablePath === null) return Promise.reject(new PdfUnavailableError());
    return this.queue.run(() => this.renderNow(executablePath, html, signal), signal);
  }

  private async renderNow(executablePath: string, html: string, signal: AbortSignal): Promise<Buffer> {
    if (signal.aborted) throw new Error('Render aborted');
    const browser = await chromium.launch({ executablePath, headless: true, chromiumSandbox: this.options.sandbox ?? true });
    const onAbort = (): void => void browser.close().catch(() => {});
    signal.addEventListener('abort', onAbort, { once: true });
    try {
      // The signal may have fired while the browser was launching, before the listener existed.
      if (signal.aborted) throw new Error('Render aborted');
      const context = await browser.newContext({ javaScriptEnabled: false, offline: true, acceptDownloads: false, serviceWorkers: 'block' });
      await context.route('**/*', (route) => route.abort());
      if (signal.aborted) throw new Error('Render aborted');
      const page = await context.newPage();
      await page.setContent(html, { waitUntil: 'load' });
      return await page.pdf({ format: 'A4', printBackground: true, preferCSSPageSize: true });
    } finally {
      signal.removeEventListener('abort', onAbort);
      await browser.close().catch(() => {});
    }
  }
}
