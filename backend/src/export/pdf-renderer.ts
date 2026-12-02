import { AppError } from '../errors';

export interface RenderOptions {
  /** Remaining time budget of this job (ms); used as the browser launch timeout. */
  timeoutMs?: number;
}

/** Renders a complete HTML document to a PDF. Implementations must stop work when `signal` aborts. */
export interface PdfRenderer {
  render(html: string, signal: AbortSignal, options?: RenderOptions): Promise<Buffer>;
}

const UNAVAILABLE_MESSAGE = 'PDF export is not available on this server';

/** 503, not retryable: no Chromium on this server. DOCX and ZIP still work (ARCHITECTURE §13.2). */
export class PdfUnavailableError extends AppError {
  constructor() {
    super('INTERNAL_ERROR', UNAVAILABLE_MESSAGE, false);
    this.name = 'PdfUnavailableError';
  }
}

/** 503, not retryable: a Chromium was found but cannot start (sandbox/root, missing libraries). Same public message. */
export class PdfLaunchError extends PdfUnavailableError {
  constructor() {
    super();
    this.name = 'PdfLaunchError';
  }
}

/** 503, retryable: the render did not finish within PDF_RENDER_TIMEOUT_MS. */
export class PdfTimeoutError extends AppError {
  constructor() {
    super('INTERNAL_ERROR', 'PDF rendering timed out. Please try again.', true);
    this.name = 'PdfTimeoutError';
  }
}

/** 503, retryable: all render slots are busy and the waiting list is full. */
export class PdfQueueFullError extends AppError {
  constructor() {
    super('INTERNAL_ERROR', 'PDF rendering is busy. Please try again.', true);
    this.name = 'PdfQueueFullError';
  }
}

/** Placeholder until a real renderer is wired in. */
export class UnavailablePdfRenderer implements PdfRenderer {
  render(): Promise<Buffer> {
    return Promise.reject(new PdfUnavailableError());
  }
}
