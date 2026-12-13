import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppContext } from '../context';
import { sendApiError } from './respond';

/** Default limit of a JSON request body (auth, extension pairing). Bodies are never logged: they can hold passwords. */
export const MAX_JSON_BODY_BYTES = 16 * 1024;

/** Largest JSON body of the speaker routes (ARCHITECTURE §17.5). */
export const MAX_SPEAKER_BODY_BYTES = 4096;

/** Largest JSON body of the bookmark routes (ARCHITECTURE §22.4). */
export const MAX_BOOKMARK_BODY_BYTES = 4096;

/** Largest JSON body of the glossary routes: 500 entries with long notes and translations (ARCHITECTURE §22.2). */
export const MAX_GLOSSARY_BODY_BYTES = 256 * 1024;

export type JsonBodyResult = { ok: true; value: unknown } | { ok: false; status: 400 | 413 | 415; message: string };
/** Alias kept for the auth / extension routes. */
export type BodyResult = JsonBodyResult;

/**
 * Read a small JSON request body. Content type must be `application/json` (415), the body at most `maxBytes`
 * (413, checked on Content-Length first and again while reading, so an oversized body is never buffered whole),
 * and valid JSON (400). A JSON content type also makes a cross-site form post impossible: browsers then send a
 * CORS preflight, which this server never answers.
 */
export async function readJsonBody(req: IncomingMessage, maxBytes = MAX_JSON_BODY_BYTES): Promise<JsonBodyResult> {
  const type = (req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/json') return { ok: false, status: 415, message: 'Content-Type must be application/json.' };
  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) return { ok: false, status: 413, message: `The body must be at most ${maxBytes} bytes.` };

  // Manual listeners instead of `for await`: leaving an async iterator early destroys the request (and its socket),
  // which would swallow the 413 answer. Data after the limit is discarded until the response was flushed.
  return new Promise<JsonBodyResult>((resolve) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const settle = (result: JsonBodyResult): void => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    req.on('data', (chunk: Buffer | string) => {
      if (settled) return;
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
      size += buf.length;
      if (size > maxBytes) {
        chunks.length = 0;
        settle({ ok: false, status: 413, message: `The body must be at most ${maxBytes} bytes.` });
        return;
      }
      chunks.push(buf);
    });
    req.on('end', () => {
      if (size === 0) return settle({ ok: false, status: 400, message: 'The request body must be JSON.' });
      try {
        settle({ ok: true, value: JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown });
      } catch {
        settle({ ok: false, status: 400, message: 'The request body is not valid JSON.' });
      }
    });
    req.on('error', () => settle({ ok: false, status: 400, message: 'The request body could not be read.' }));
    req.on('close', () => settle({ ok: false, status: 400, message: 'The request body could not be read.' }));
  });
}

/**
 * Answer a failed {@link readJsonBody}. After a 413 the connection is closed so the rest of the body is not read:
 * with `Connection: close` Node ends the socket itself once the answer is flushed. Destroying the request on the
 * response's 'finish' instead cut the socket before the answer had left it, so a client still sending its body got
 * ECONNRESET and never saw the 413 (every time on Windows).
 */
export function sendBodyError(_req: IncomingMessage, res: ServerResponse, failure: Extract<JsonBodyResult, { ok: false }>): void {
  if (failure.status === 413) {
    sendApiError(res, 413, 'INVALID_MESSAGE', failure.message, false, { Connection: 'close' });
    return;
  }
  sendApiError(res, failure.status, 'INVALID_MESSAGE', failure.message);
}

/**
 * A mutating request must not come from a foreign web page: an `Origin` header, if present, has to be one of
 * ALLOWED_ORIGINS. Non-browser clients send none. Returns true when the request may continue (else it answered 403).
 */
export function requireAllowedOrigin(req: IncomingMessage, res: ServerResponse, app: AppContext): boolean {
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  if (app.config.allowedOrigins.includes(origin.replace(/\/+$/, ''))) return true;
  sendApiError(res, 403, 'INVALID_MESSAGE', 'Origin not allowed.');
  return false;
}
