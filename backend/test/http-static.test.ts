import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createStaticHandler } from '../src/http/static';
import { createServer, type Server } from 'node:http';
import { makeTmpDir } from './helpers/tmp';

const HTML = { 'X-Test-Set': 'html', 'X-Frame-Options': 'DENY' };
const ASSET = { 'X-Test-Set': 'asset' };

function dist(): string {
  const dir = makeTmpDir('p01-dist-');
  mkdirSync(join(dir, 'assets'));
  writeFileSync(join(dir, 'index.html'), '<html></html>');
  writeFileSync(join(dir, 'other.html'), '<p></p>');
  writeFileSync(join(dir, 'assets', 'app-123.js'), 'x=1');
  writeFileSync(join(dir, 'robots.txt'), 'ok');
  writeFileSync(join(dir, 'assets', 'app-123.js.map'), '{}');
  return dir;
}

const servers: Server[] = [];
afterEach(async () => {
  const all = servers.splice(0);
  for (const s of all) s.closeAllConnections();
  await Promise.all(all.map((s) => new Promise<void>((r) => s.close(() => r()))));
});

async function serve(options?: Parameters<typeof createStaticHandler>[1], preHeaders: Record<string, string> = {}): Promise<string> {
  const handler = createStaticHandler(dist(), options);
  const server = createServer((req, res) => {
    for (const [k, v] of Object.entries(preHeaders)) res.setHeader(k, v);
    void Promise.resolve(handler(req, res, new URL(req.url ?? '/', 'http://x'))).then((ok: boolean) => {
      if (!ok) {
        res.writeHead(404);
        res.end();
      }
    });
  });
  servers.push(server);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const addr = server.address();
  return `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
}

describe('static handler security headers', () => {
  it('index.html, the SPA fallback and other .html files get the html set', async () => {
    const base = await serve({ htmlHeaders: HTML, assetHeaders: ASSET });
    for (const path of ['/', '/index.html', '/login', '/meetings/abc', '/other.html']) {
      const res = await fetch(base + path);
      expect(res.status, path).toBe(200);
      expect(res.headers.get('x-test-set'), path).toBe('html');
      expect(res.headers.get('x-frame-options')).toBe('DENY');
    }
  });

  it('assets and other files get the asset set; cache headers are unchanged', async () => {
    const base = await serve({ htmlHeaders: HTML, assetHeaders: ASSET });
    const js = await fetch(`${base}/assets/app-123.js`);
    expect(js.headers.get('x-test-set')).toBe('asset');
    expect(js.headers.get('cache-control')).toBe('public, max-age=31536000, immutable');
    expect(js.headers.get('x-content-type-options')).toBe('nosniff');
    const txt = await fetch(`${base}/robots.txt`);
    expect(txt.headers.get('x-test-set')).toBe('asset');
    expect(txt.headers.get('cache-control')).toBe('public, max-age=3600');
    expect((await fetch(`${base}/`)).headers.get('cache-control')).toBe('no-cache');
  });

  it('HEAD carries the headers too', async () => {
    const base = await serve({ htmlHeaders: HTML, assetHeaders: ASSET });
    expect((await fetch(`${base}/`, { method: 'HEAD' })).headers.get('x-test-set')).toBe('html');
  });

  it('works without options (no extra headers)', async () => {
    const base = await serve();
    const res = await fetch(`${base}/`);
    expect(res.status).toBe(200);
    expect(res.headers.get('x-test-set')).toBeNull();
  });

  it('missing files still fall through (404)', async () => {
    const base = await serve({ htmlHeaders: HTML, assetHeaders: ASSET });
    expect((await fetch(`${base}/assets/nope.js`)).status).toBe(404);
  });

  it('assets do not inherit the API Content-Security-Policy set earlier; html keeps its own', async () => {
    const api = { 'Content-Security-Policy': "default-src 'none'", 'X-Frame-Options': 'DENY' };
    const base = await serve({ htmlHeaders: { ...HTML, 'Content-Security-Policy': "default-src 'self'" }, assetHeaders: ASSET }, api);
    const js = await fetch(`${base}/assets/app-123.js`);
    expect(js.headers.get('content-security-policy')).toBeNull();
    expect(js.headers.get('x-frame-options')).toBe('DENY');
    expect((await fetch(`${base}/`)).headers.get('content-security-policy')).toBe("default-src 'self'");
  });

  it('source maps: served by default, 404 with blockSourceMaps', async () => {
    const open = await serve({ assetHeaders: ASSET });
    expect((await fetch(`${open}/assets/app-123.js.map`)).status).toBe(200);
    const blocked = await serve({ assetHeaders: ASSET, blockSourceMaps: true });
    expect((await fetch(`${blocked}/assets/app-123.js.map`)).status).toBe(404);
    expect((await fetch(`${blocked}/assets/app-123.js.MAP`)).status).toBe(404);
    expect((await fetch(`${blocked}/assets/app-123.js`)).status).toBe(200);
  });
});
