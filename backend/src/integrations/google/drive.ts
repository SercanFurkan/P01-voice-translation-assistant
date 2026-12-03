import { randomBytes } from 'node:crypto';
import type { ExportDocument } from '../../export/doc-model';
import { renderExportHtml } from '../../export/html/render';
import { callWithRetry, type RetryDeps, type TokenAccess } from '../http';
import { ExportError } from '../errors';

export const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';

/** `<title> — <yyyy-mm-dd>` with the session start date in UTC (ARCHITECTURE §18.7). */
export function googleDocName(title: string, startedAt: string): string {
  const date = new Date(startedAt);
  const day = Number.isNaN(date.getTime()) ? '0000-00-00' : date.toISOString().slice(0, 10);
  return `${title} — ${day}`;
}

export interface Multipart {
  contentType: string;
  body: Buffer;
}

/**
 * `multipart/related` body of a Drive upload: part 1 the JSON metadata (converted to a Google Doc), part 2 the HTML
 * bytes untouched. The boundary is random and re-drawn if it occurs in the payload.
 */
export function buildMultipart(input: { name: string; folderId?: string; html: Buffer }): Multipart {
  const metadata = Buffer.from(
    JSON.stringify({ name: input.name, mimeType: GOOGLE_DOC_MIME, ...(input.folderId ? { parents: [input.folderId] } : {}) }),
    'utf8',
  );
  let boundary = `minuvo-${randomBytes(16).toString('hex')}`;
  while (input.html.includes(boundary) || metadata.includes(boundary)) boundary = `minuvo-${randomBytes(16).toString('hex')}`;
  const crlf = '\r\n';
  const body = Buffer.concat([
    Buffer.from(`--${boundary}${crlf}Content-Type: application/json; charset=UTF-8${crlf}${crlf}`),
    metadata,
    Buffer.from(`${crlf}--${boundary}${crlf}Content-Type: text/html; charset=UTF-8${crlf}${crlf}`),
    input.html,
    Buffer.from(`${crlf}--${boundary}--${crlf}`),
  ]);
  return { contentType: `multipart/related; boundary=${boundary}`, body };
}

export interface GoogleDocsClientOptions {
  uploadUrl: string;
  tokens: TokenAccess;
  retry: RetryDeps;
}

export class GoogleDocsClient {
  constructor(private readonly options: GoogleDocsClientOptions) {}

  /** Uploads the document as HTML, converted to a Google Doc. Returns the Doc's `webViewLink`. */
  async exportDocument(doc: ExportDocument, input: { startedAt: string; folderId?: string }): Promise<{ url: string }> {
    const multipart = buildMultipart({
      name: googleDocName(doc.title, input.startedAt),
      ...(input.folderId ? { folderId: input.folderId } : {}),
      html: Buffer.from(renderExportHtml(doc), 'utf8'),
    });
    const res = await callWithRetry(this.options.retry, this.options.tokens, (token, signal) =>
      fetch(`${this.options.uploadUrl}?uploadType=multipart&fields=id,webViewLink`, {
        method: 'POST',
        signal,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': multipart.contentType },
        body: multipart.body,
      }),
    );
    let url: unknown;
    try {
      url = ((await res.json()) as { webViewLink?: unknown }).webViewLink;
    } catch {
      url = undefined;
    }
    if (typeof url !== 'string') throw new ExportError('EXPORT_FAILED', 'The provider answered with an unexpected body.', true);
    return { url };
  }
}
