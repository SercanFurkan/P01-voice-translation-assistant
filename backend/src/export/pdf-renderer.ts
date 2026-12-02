import { AppError } from '../errors';

/** Renders a complete HTML document to a PDF. Implementations must stop work when `signal` aborts. */
export interface PdfRenderer {
  render(html: string, signal: AbortSignal): Promise<Buffer>;
}

/** 503, not retryable: no Chromium on this server. DOCX and ZIP still work (ARCHITECTURE §13.2). */
export class PdfUnavailableError extends AppError {
  constructor() {
    super('INTERNAL_ERROR', 'PDF export is not available on this server', false);
    this.name = 'PdfUnavailableError';
  }
}

/** Placeholder until a real renderer is wired in. */
export class UnavailablePdfRenderer implements PdfRenderer {
  render(): Promise<Buffer> {
    return Promise.reject(new PdfUnavailableError());
  }
}
