import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import type { ServerResponse } from 'node:http';
import { extname, join, normalize, resolve, sep } from 'node:path';
import type { FallbackHandler } from './router';

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
};

async function fileInfo(path: string): Promise<{ size: number } | null> {
  try {
    const s = await stat(path);
    return s.isFile() ? { size: s.size } : null;
  } catch {
    return null;
  }
}

export interface StaticOptions {
  /** Security headers for `.html` responses (incl. the SPA fallback). */
  htmlHeaders?: Record<string, string>;
  /** Security headers for every other file. */
  assetHeaders?: Record<string, string>;
  /** Answer 404 for `*.map` files (production: source maps are not published). */
  blockSourceMaps?: boolean;
}

function send(res: ServerResponse, method: string, path: string, size: number, cacheControl: string, extra: Record<string, string> = {}): void {
  // The API set (default-src 'none') is applied to every response first; files must not inherit it. Workers and
  // scripts loaded later would otherwise be governed by it.
  if (extname(path).toLowerCase() !== '.html') res.removeHeader('Content-Security-Policy');
  res.writeHead(200, {
    ...extra,
    'Content-Type': MIME[extname(path).toLowerCase()] ?? 'application/octet-stream',
    'Content-Length': size,
    'Cache-Control': cacheControl,
    'X-Content-Type-Options': 'nosniff',
  });
  if (method === 'HEAD') {
    res.end();
    return;
  }
  const stream = createReadStream(path);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
}

/**
 * Serves the built frontend (`frontend/dist`) for non-API GET/HEAD requests.
 * Unknown paths without a file extension fall back to index.html (single-page app).
 * Returns false (-> 404) when the folder does not exist, the file is missing, or the path escapes the root.
 */
export function createStaticHandler(rootDir: string, options: StaticOptions = {}): FallbackHandler {
  const htmlHeaders = options.htmlHeaders ?? {};
  const assetHeaders = options.assetHeaders ?? {};
  const headersFor = (path: string) => (extname(path).toLowerCase() === '.html' ? htmlHeaders : assetHeaders);
  const root = resolve(rootDir);
  return async (req, res, url) => {
    let pathname: string;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return false;
    }
    if (pathname.includes('\0')) return false;
    const method = (req.method ?? 'GET').toUpperCase();
    if (options.blockSourceMaps && pathname.toLowerCase().endsWith('.map')) return false;

    const target = normalize(join(root, pathname));
    if (target !== root && !target.startsWith(root + sep)) return false;

    const candidate = pathname.endsWith('/') || target === root ? join(target, 'index.html') : target;
    const direct = await fileInfo(candidate);
    if (direct) {
      const immutable = pathname.startsWith('/assets/');
      const isIndex = candidate.endsWith(`${sep}index.html`);
      send(res, method, candidate, direct.size, immutable ? 'public, max-age=31536000, immutable' : isIndex ? 'no-cache' : 'public, max-age=3600', headersFor(candidate));
      return true;
    }
    if (extname(pathname) === '') {
      const index = join(root, 'index.html');
      const info = await fileInfo(index);
      if (info) {
        send(res, method, index, info.size, 'no-cache', htmlHeaders);
        return true;
      }
    }
    return false;
  };
}
