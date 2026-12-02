import { chromium, errors, type Browser } from 'playwright-core';
import { PdfLaunchError, PdfTimeoutError, PdfUnavailableError, type PdfRenderer, type RenderOptions } from '../pdf-renderer';
import { resolveChromiumPath } from './chromium-path';

export interface ChromiumRendererOptions {
  /** PDF_CHROMIUM_PATH. */
  executablePath?: string | null;
  /** PDF_CHROMIUM_SANDBOX (default true). */
  sandbox?: boolean;
  /** Replaces `chromium.launch` (tests). */
  launcher?: Launcher;
}

export interface LaunchOptions {
  executablePath: string;
  headless: true;
  chromiumSandbox: boolean;
  /** Launch timeout in ms (Playwright's default would be 180 s). */
  timeout: number;
}
export type Launcher = (options: LaunchOptions) => Promise<Browser>;

/** Launch timeout when the caller gives no budget. */
const DEFAULT_LAUNCH_TIMEOUT_MS = 20_000;

/**
 * Headless Chromium renderer (ARCHITECTURE §13.6). Fully offline: JavaScript off, network off, every request aborted.
 * Concurrency and queueing belong to the ExportService. One browser per render, always closed in `finally` (which also removes Playwright's temporary profile).
 */
export class ChromiumPdfRenderer implements PdfRenderer {
  private resolved: { path: string | null } | null = null;

  constructor(private readonly options: ChromiumRendererOptions = {}) {}

  /** Path of the Chromium binary, or null when none is installed (resolved once, lazily). */
  get executablePath(): string | null {
    this.resolved ??= {
      path: resolveChromiumPath({ configured: this.options.executablePath ?? null, playwrightPath: () => chromium.executablePath() }),
    };
    return this.resolved.path;
  }

  async render(html: string, signal: AbortSignal, options: RenderOptions = {}): Promise<Buffer> {
    const executablePath = this.executablePath;
    if (executablePath === null) throw new PdfUnavailableError();
    if (signal.aborted) throw new Error('Render aborted');
    const launch = this.options.launcher ?? ((o) => chromium.launch(o));
    const deadline = Date.now() + (options.timeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS);
    let browser: Browser;
    try {
      browser = await launch({
        executablePath,
        headless: true,
        chromiumSandbox: this.options.sandbox ?? true,
        timeout: Math.max(1, options.timeoutMs ?? DEFAULT_LAUNCH_TIMEOUT_MS),
      });
    } catch (err) {
      // The launch timeout equals the remaining budget, so it races the service timer: a launch that ran out of
      // time (or whose job was aborted) is a retryable timeout, not an unusable Chromium.
      if (signal.aborted || err instanceof errors.TimeoutError || Date.now() >= deadline) throw new PdfTimeoutError();
      // The Playwright message can contain paths and system details: it is dropped here, only the type survives.
      throw new PdfLaunchError();
    }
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
