import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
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

/** How long the socket keeps draining (and discarding) a body after a 413 before it is cut (lingering close). */
export const BODY_ERROR_LINGER_MS = 1000;

type LingerSocket = Socket & { destroySoon?: () => void };

/** Sockets that answered a 413 with `Connection: close`: nothing more is processed on them (see {@link isClosingAfterBodyError}). */
const closingSockets = new WeakSet<Socket>();

/**
 * True when `socket` already answered a 413 with `Connection: close`. A request pipelined behind it (for example
 * sent during the linger) must never reach a handler; the HTTP server entry destroys the socket instead.
 */
export function isClosingAfterBodyError(socket: Socket | null | undefined): boolean {
  return socket !== null && socket !== undefined && closingSockets.has(socket);
}

/**
 * Lingering close: when Node ends the socket after a `Connection: close` answer, send FIN but keep reading (and
 * discarding) for at most `lingerMs` before destroying it. Closing a socket that still has unread incoming data makes
 * the OS answer with a TCP reset, and a client that is still sending then loses the answer it had not read yet
 * (Windows drops it every time).
 *
 * Relies on an undocumented Node internal: `socket.destroySoon()`, whose only HTTP server call site is
 * `resOnFinish` in `lib/_http_server.js` (Node 24: called when the finished response is the last one, `res._last`,
 * which a `Connection: close` header sets). The override is installed only if that method exists, once per socket,
 * and runs once; if Node stops calling it, this degrades to Node's normal close. Pinned by `test/http-auth.test.ts`
 * ("keeps sending after the 413": the close comes after the linger, not at once; "pipelined behind an oversized
 * body": no second request is processed) and `test/http-glossaries.test.ts` (413 over 256 KB through `node:http`).
 */
function lingerOnClose(socket: Socket, lingerMs: number): void {
  const target = socket as LingerSocket;
  closingSockets.add(socket);
  const original = target.destroySoon;
  if (typeof original !== 'function' || Object.prototype.hasOwnProperty.call(target, 'destroySoon')) return;
  let started = false;
  target.destroySoon = () => {
    if (started) return;
    started = true;
    try {
      socket.end();
      socket.resume();
      const timer = setTimeout(() => socket.destroy(), lingerMs);
      timer.unref();
      socket.once('close', () => clearTimeout(timer));
    } catch {
      original.call(socket); // Node's own close
    }
  };
}

/**
 * Answer a failed {@link readJsonBody}. After a 413 the connection is closed so the rest of the body is never
 * buffered: `Connection: close`, then a lingering close of at most {@link BODY_ERROR_LINGER_MS}, so a client that is
 * still sending its body receives the 413 instead of a reset.
 */
export function sendBodyError(req: IncomingMessage, res: ServerResponse, failure: Extract<JsonBodyResult, { ok: false }>): void {
  if (failure.status === 413) {
    lingerOnClose(req.socket, BODY_ERROR_LINGER_MS);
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
