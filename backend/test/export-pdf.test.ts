import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { describe, expect, it } from 'vitest';
import { buildExportDocument } from '../src/export/doc-model';
import { renderExportHtml } from '../src/export/html/render';
import { ChromiumPdfRenderer } from '../src/export/pdf/chromium-renderer';
import { resolveChromiumPath } from '../src/export/pdf/chromium-path';
import { loadFontCss } from '../src/export/pdf/fonts';
import { RenderQueue } from '../src/export/pdf/queue';
import { errors } from 'playwright-core';
import { PdfLaunchError, PdfQueueFullError, PdfTimeoutError, PdfUnavailableError } from '../src/export/pdf-renderer';
import { SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const probe = new ChromiumPdfRenderer({ executablePath: process.env.PDF_CHROMIUM_PATH ?? null });
const chromiumPath = probe.executablePath;

async function pdfText(pdf: Buffer): Promise<string> {
  const task = getDocument({ data: new Uint8Array(pdf), useSystemFonts: false, verbosity: 0 });
  const doc = await task.promise;
  const pages: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const content = await (await doc.getPage(i)).getTextContent();
    pages.push(content.items.map((it) => ('str' in it ? it.str : '')).join(' '));
  }
  // pdfjs-dist 6 closes the document through its loading task.
  await task.destroy();
  return pages.join('\n');
}

function htmlFor(text: string): string {
  const notes = { ...SAMPLE_NOTES_TR, overview: text };
  const doc = buildExportDocument(sampleView({ finalNotes: [notes] }), { lang: 'all', include: ['notes', 'transcript'], timeZone: 'UTC' });
  return renderExportHtml(doc, { fontCss: loadFontCss() });
}

describe.skipIf(chromiumPath === null)('ChromiumPdfRenderer smoke test (needs an installed Chromium)', () => {
  const renderer = new ChromiumPdfRenderer({ executablePath: chromiumPath, sandbox: process.env.PDF_CHROMIUM_SANDBOX !== 'false' });

  it('renders a PDF whose text contains the Turkish characters', async () => {
    const pdf = await renderer.render(htmlFor('Test ığüşöç İ metni'), new AbortController().signal);
    expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    const text = await pdfText(pdf);
    // pdf.js splits text runs at glyph gaps, so compare without whitespace
    expect(text.replace(/\s+/g, '')).toContain('ığüşöçİ');
  }, 60_000);

  it('makes no network request, runs no script, even when the HTML tries (CSP removed to test the renderer itself)', async () => {
    let hits = 0;
    const server = createServer((_req, res) => {
      hits++;
      res.end('x');
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as AddressInfo).port;
    try {
      const html = htmlFor('plain')
        .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>\n/, '')
        .replace('</body>', `<img src="http://127.0.0.1:${port}/x.png"><link rel="stylesheet" href="http://127.0.0.1:${port}/s.css"><script>document.body.append('SCRIPT-RAN')</script></body>`);
      expect(html).not.toContain('Content-Security-Policy');
      const pdf = await renderer.render(html, new AbortController().signal);
      expect(pdf.subarray(0, 5).toString('latin1')).toBe('%PDF-');
      expect(await pdfText(pdf)).not.toContain('SCRIPT-RAN');
      expect(hits).toBe(0);
    } finally {
      await new Promise<void>((r) => server.close(() => r()));
    }
  }, 60_000);

  it('aborting rejects', async () => {
    const controller = new AbortController();
    const p = renderer.render(htmlFor('x'), controller.signal);
    p.catch(() => {});
    setTimeout(() => controller.abort(), 50);
    await expect(p).rejects.toThrow();
  }, 60_000);
});

describe('ChromiumPdfRenderer without a browser', () => {
  it('rejects with PdfUnavailableError (503, not retryable)', async () => {
    const r = new ChromiumPdfRenderer({ executablePath: '/nonexistent/chromium' });
    await expect(r.render('<p>x</p>', new AbortController().signal)).rejects.toBeInstanceOf(PdfUnavailableError);
    const e = new PdfUnavailableError();
    expect(e).toMatchObject({ code: 'INTERNAL_ERROR', retryable: false, message: 'PDF export is not available on this server' });
  });
});

describe('resolveChromiumPath', () => {
  const has = (...present: string[]) => (p: string) => present.includes(p);
  const base = { playwrightPath: () => '/pw/chrome', systemPaths: ['/usr/bin/chromium', '/usr/bin/google-chrome'] };
  it('prefers the configured path, then playwright, then system paths', () => {
    expect(resolveChromiumPath({ ...base, configured: '/my/chrome', exists: has('/my/chrome', '/pw/chrome') })).toBe('/my/chrome');
    expect(resolveChromiumPath({ ...base, configured: null, exists: has('/pw/chrome', '/usr/bin/chromium') })).toBe('/pw/chrome');
    expect(resolveChromiumPath({ ...base, configured: null, exists: has('/usr/bin/google-chrome') })).toBe('/usr/bin/google-chrome');
  });
  it('does not silently replace a configured path that is missing; returns null when nothing exists', () => {
    expect(resolveChromiumPath({ ...base, configured: '/gone', exists: has('/pw/chrome') })).toBeNull();
    expect(resolveChromiumPath({ ...base, configured: null, exists: has() })).toBeNull();
  });
  it('survives playwright failing to compute a path', () => {
    const playwrightPath = () => {
      throw new Error('no browsers');
    };
    expect(resolveChromiumPath({ configured: null, playwrightPath, systemPaths: ['/usr/bin/chromium'], exists: has('/usr/bin/chromium') })).toBe('/usr/bin/chromium');
  });
});

describe('fonts', () => {
  it('inlines latin, latin-ext, cyrillic and arabic faces as data URIs with unicode ranges, no remote URLs', () => {
    const css = loadFontCss();
    expect(css).toContain("font-family:'Noto Sans'");
    expect(css).toContain("font-family:'Noto Naskh Arabic'");
    expect((css.match(/@font-face/g) ?? []).length).toBe(8); // (latin, latin-ext, cyrillic, arabic) x (400, 700)
    expect(css).toContain('unicode-range:U+');
    expect(css).not.toMatch(/url\((?!data:)/);
    expect(loadFontCss()).toBe(css); // cached
  });
});

describe('RenderQueue', () => {
  const gate = () => {
    let open!: () => void;
    const p = new Promise<void>((r) => (open = r));
    return { p, open };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  it('runs at most `concurrency` tasks at once and starts the next when one finishes', async () => {
    const q = new RenderQueue(2);
    const gates = [gate(), gate(), gate(), gate()];
    const started: number[] = [];
    const results = gates.map((g, i) =>
      q.run(async () => {
        started.push(i);
        await g.p;
        return i;
      }, new AbortController().signal),
    );
    await tick();
    expect(started).toEqual([0, 1]);
    expect(q.active).toBe(2);
    expect(q.queued).toBe(2);
    gates[0]!.open();
    await tick();
    expect(started).toEqual([0, 1, 2]);
    gates[1]!.open();
    gates[2]!.open();
    gates[3]!.open();
    expect(await Promise.all(results)).toEqual([0, 1, 2, 3]);
    expect(q.active).toBe(0);
  });

  it('a queued job whose signal aborts leaves the queue without running', async () => {
    const q = new RenderQueue(1);
    const g = gate();
    const first = q.run(() => g.p, new AbortController().signal);
    const c = new AbortController();
    let ran = false;
    const second = q.run(async () => void (ran = true), c.signal);
    await tick();
    expect(q.queued).toBe(1);
    c.abort();
    await expect(second).rejects.toThrow('aborted');
    expect(q.queued).toBe(0);
    g.open();
    await first;
    expect(ran).toBe(false);
  });

  it('rejects at once when all slots are busy and the waiting list is full', async () => {
    const q = new RenderQueue(2, 8);
    const g = gate();
    const live = Array.from({ length: 10 }, () => q.run(() => g.p, new AbortController().signal));
    await tick();
    expect(q.active).toBe(2);
    expect(q.queued).toBe(8);
    await expect(q.run(async () => 'x', new AbortController().signal)).rejects.toBeInstanceOf(PdfQueueFullError);
    expect(q.queued).toBe(8);
    g.open();
    await Promise.all(live);
    expect(await q.run(async () => 'ok', new AbortController().signal)).toBe('ok');
  });

  it('releases the slot when a task throws', async () => {
    const q = new RenderQueue(1);
    await expect(q.run(() => Promise.reject(new Error('x')), new AbortController().signal)).rejects.toThrow('x');
    expect(await q.run(async () => 'ok', new AbortController().signal)).toBe('ok');
  });
});

describe('ChromiumPdfRenderer with an injected launcher', () => {
  /** A fake Playwright browser that records close() and (optionally) resolves its pdf. */
  function fakeBrowser(pdf: Buffer = Buffer.from('%PDF-fake')) {
    const state = { closed: 0 };
    const page = { setContent: async () => {}, pdf: async () => pdf };
    const context = { route: async () => {}, newPage: async () => page };
    const browser = { close: async () => void state.closed++, newContext: async () => context };
    return { state, browser: browser as never };
  }
  const exe = process.execPath; // any existing file
  const sig = () => new AbortController().signal;

  it('passes the remaining budget as launch timeout and closes the browser after a successful render', async () => {
    const f = fakeBrowser();
    let seen: { timeout: number; chromiumSandbox: boolean } | null = null;
    const r = new ChromiumPdfRenderer({ executablePath: exe, sandbox: false, launcher: async (o) => ((seen = o), f.browser) });
    expect((await r.render('<p/>', sig(), { timeoutMs: 4321 })).toString()).toBe('%PDF-fake');
    expect(seen).toMatchObject({ timeout: 4321, chromiumSandbox: false });
    expect(f.state.closed).toBe(1);
  });

  it('a failing launch becomes PdfLaunchError without the original message', async () => {
    const r = new ChromiumPdfRenderer({ executablePath: exe, launcher: async () => { throw new Error('/home/x/chrome: error while loading shared libraries'); } });
    const err = await r.render('<p/>', sig()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(PdfLaunchError);
    expect((err as Error).message).toBe('PDF export is not available on this server');
  });

  it('a launch that runs into its timeout is always a retryable PdfTimeoutError (race with the service timer)', async () => {
    for (let i = 0; i < 50; i++) {
      const c = new AbortController();
      // Hangs until its `timeout`, then rejects like Playwright; the service timer may fire just before or after.
      const launcher = (o: { timeout: number }) =>
        new Promise<never>((_, reject) => setTimeout(() => reject(new errors.TimeoutError(`launch timeout ${o.timeout}ms exceeded`)), o.timeout));
      const r = new ChromiumPdfRenderer({ executablePath: exe, launcher: launcher as never });
      if (i % 2) setTimeout(() => c.abort(), 5);
      const err = await r.render('<p/>', c.signal, { timeoutMs: 5 }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(PdfTimeoutError);
      expect(err).not.toBeInstanceOf(PdfLaunchError);
    }
  });

  it('abort during launch: the browser is closed as soon as the launch resolves', async () => {
    const f = fakeBrowser();
    let finishLaunch!: () => void;
    const r = new ChromiumPdfRenderer({ executablePath: exe, launcher: () => new Promise((res) => (finishLaunch = () => res(f.browser))) });
    const c = new AbortController();
    const p = r.render('<p/>', c.signal);
    p.catch(() => {});
    await new Promise((x) => setTimeout(x, 10));
    c.abort();
    expect(f.state.closed).toBe(0);
    finishLaunch();
    await expect(p).rejects.toThrow('aborted');
    expect(f.state.closed).toBe(1);
  });

  it('abort during the render closes the browser', async () => {
    const f = fakeBrowser();
    const c = new AbortController();
    const hang = { setContent: () => new Promise<void>(() => {}) };
    const browser = { close: async () => void f.state.closed++, newContext: async () => ({ route: async () => {}, newPage: async () => hang }) } as never;
    const r = new ChromiumPdfRenderer({ executablePath: exe, launcher: async () => browser });
    const p = r.render('<p/>', c.signal);
    p.catch(() => {});
    await new Promise((x) => setTimeout(x, 10));
    c.abort();
    await new Promise((x) => setTimeout(x, 10));
    expect(f.state.closed).toBeGreaterThanOrEqual(1);
  });
});
