import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, SpeechServices } from '@p01/shared';
import type { RunningApp } from '../src/app';
import type { ExportDocument } from '../src/export/doc-model';
import { PdfLaunchError, UnavailablePdfRenderer, type PdfRenderer } from '../src/export/pdf-renderer';
import { createLogger } from '../src/log';
import { startTestApp } from './helpers/app';
import { FakeNotesGenerator, FakeNotesTranslator, createFakeServices, fakeNotes } from './helpers/fake-services';
import { CapturingSink, FakeStt, tick } from './helpers/fakes';

const apps: RunningApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

const SECRET_TEXT = 'Gizli toplanti metni 12345';

interface Boot {
  app: RunningApp;
  stt: FakeStt;
  notes: FakeNotesGenerator;
  docxDocs: ExportDocument[];
  zipCalls: number[];
  pdfHtml: string[];
  logLines: string[];
}

async function boot(opts: { renderer?: PdfRenderer | null; env?: Record<string, string> } = {}): Promise<Boot> {
  const stt = new FakeStt();
  const notes = new FakeNotesGenerator();
  let n = 0;
  notes.impl = async (req) => fakeNotes({ sessionId: req.sessionId, language: req.language, generatedAt: `2026-11-20T15:00:${String(++n).padStart(2, '0')}.000Z` });
  const services: SpeechServices = createFakeServices({ stt, notes, notesTranslator: new FakeNotesTranslator() });
  const docxDocs: ExportDocument[] = [];
  const zipCalls: number[] = [];
  const pdfHtml: string[] = [];
  const logLines: string[] = [];
  const renderer: PdfRenderer =
    opts.renderer === null
      ? new UnavailablePdfRenderer()
      : (opts.renderer ?? {
          render: async (html) => {
            pdfHtml.push(html);
            return Buffer.from('%PDF-fake');
          },
        });
  const app = await startTestApp({ LIVE_NOTES: 'false', ...opts.env }, services, {
    logger: createLogger({ level: 'debug', sink: (l) => logLines.push(l) }),
    pdfRenderer: renderer,
    exportBuilders: {
      docx: (doc) => {
        docxDocs.push(doc);
        return Buffer.from('docx-bytes');
      },
      zip: () => {
        zipCalls.push(1);
        return Buffer.from('zip-bytes');
      },
    },
  });
  apps.push(app);
  return { app, stt, notes, docxDocs, zipCalls, pdfHtml, logLines };
}

async function meeting(b: Boot, ended = true) {
  const sink = new CapturingSink();
  const session = await b.app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr', 'en'] }, sink);
  b.stt.current.final(SECRET_TEXT, 'tr', 0, 1000);
  await tick();
  if (ended) {
    await session.end('user');
    await session.settled();
  }
  return { session, id: session.id };
}

const get = (b: Boot, id: string, query: string) => fetch(`${b.app.url}/api/sessions/${id}/export${query}`);
const errorOf = async (res: Response) => ((await res.json()) as ApiErrorResponse).error;

describe('GET /export: validation', () => {
  it.each([
    ['missing format', ''],
    ['unknown format', '?format=rtf'],
    ['bad lang', '?format=docx&lang=xx'],
    ['empty lang', '?format=docx&lang='],
    ['empty include', '?format=docx&include='],
    ['unknown include', '?format=docx&include=notes,summary'],
    ['duplicate include', '?format=docx&include=notes,notes'],
    ['preset with pdf', '?format=pdf&preset=notebooklm'],
    ['preset with docx', '?format=docx&preset=notebooklm'],
    ['unknown preset', '?format=zip&preset=obsidian'],
  ])('400 INVALID_MESSAGE: %s', async (_name, query) => {
    const b = await boot();
    const { id } = await meeting(b);
    const res = await get(b, id, query);
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('INVALID_MESSAGE');
  });

  it('400 when lang is valid but not a session language (checked after the lookup)', async () => {
    const b = await boot();
    const { id } = await meeting(b);
    const res = await get(b, id, '?format=docx&lang=de');
    expect(res.status).toBe(400);
    expect((await errorOf(res)).code).toBe('INVALID_MESSAGE');
  });

  it('404 for an unknown or malformed session id; syntax errors win over the lookup', async () => {
    const b = await boot();
    const unknown = await get(b, '00000000-0000-4000-8000-000000000000', '?format=docx');
    expect(unknown.status).toBe(404);
    expect((await errorOf(unknown)).code).toBe('NOT_FOUND');
    expect((await get(b, 'nope', '?format=docx')).status).toBe(404);
    expect((await get(b, '00000000-0000-4000-8000-000000000000', '?format=nope')).status).toBe(400);
    expect((await get(b, '00000000-0000-4000-8000-000000000000', '?format=docx&lang=de')).status).toBe(404);
  });

  it('409 INVALID_STATE when notes are requested explicitly but none exist', async () => {
    const b = await boot();
    const { id } = await meeting(b, false);
    const res = await get(b, id, '?format=docx&include=notes');
    expect(res.status).toBe(409);
    expect((await errorOf(res)).code).toBe('INVALID_STATE');
  });

  it('without include, an active session without notes exports the transcript only', async () => {
    const b = await boot();
    const { id } = await meeting(b, false);
    const res = await get(b, id, '?format=docx');
    expect(res.status).toBe(200);
    expect(b.docxDocs[0]!.notes).toEqual([]);
    expect(b.docxDocs[0]!.transcript).toHaveLength(1);
  });

  it('without include, an ended session exports notes + transcript; include narrows it', async () => {
    const b = await boot();
    const { id } = await meeting(b);
    await get(b, id, '?format=docx');
    expect(b.docxDocs[0]!.notes).toHaveLength(2);
    expect(b.docxDocs[0]!.transcript).not.toBeNull();
    await get(b, id, '?format=docx&include=notes');
    expect(b.docxDocs[1]!.transcript).toBeNull();
    await get(b, id, '?format=docx&lang=en&include=transcript,notes');
    expect(b.docxDocs[2]!.notes.map((n) => n.language)).toEqual(['en']);
  });
});

describe('GET /export: success headers', () => {
  it.each([
    ['pdf', 'application/pdf', 'pdf'],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', 'docx'],
    ['zip', 'application/zip', 'zip'],
  ])('%s: content type, no-store, attachment filename', async (format, type, ext) => {
    const b = await boot();
    const { id } = await meeting(b);
    const res = await get(b, id, `?format=${format}`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe(type);
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(res.headers.get('content-disposition')).toMatch(new RegExp(`^attachment; filename="meeting-\\d{4}-\\d{2}-\\d{2}-\\d{4}-${id.slice(0, 8)}\\.${ext}"$`));
    expect((await res.arrayBuffer()).byteLength).toBeGreaterThan(0);
  });

  it('adds -<lang> to the filename for one language, none for all; zip accepts the explicit preset', async () => {
    const b = await boot();
    const { id } = await meeting(b);
    const en = await get(b, id, '?format=zip&lang=en&preset=notebooklm');
    expect(en.headers.get('content-disposition')).toMatch(new RegExp(`${id.slice(0, 8)}-en\\.zip"$`));
    const all = await get(b, id, '?format=docx&lang=all');
    expect(all.headers.get('content-disposition')).toMatch(new RegExp(`${id.slice(0, 8)}\\.docx"$`));
  });

  it('pdf: the renderer gets HTML with the transcript, escaped', async () => {
    const b = await boot();
    const { id } = await meeting(b);
    await get(b, id, '?format=pdf&include=transcript');
    expect(b.pdfHtml[0]).toContain('<html lang="tr"');
    expect(b.pdfHtml[0]).toContain(SECRET_TEXT);
  });
});

describe('GET /export: cache', () => {
  it('ended session: identical requests build once; other params build again', async () => {
    const b = await boot();
    const { id } = await meeting(b);
    const first = await get(b, id, '?format=docx&include=notes,transcript');
    const second = await get(b, id, '?format=docx&include=transcript,notes'); // same canonical include
    expect(Buffer.from(await first.arrayBuffer()).equals(Buffer.from(await second.arrayBuffer()))).toBe(true);
    expect(b.docxDocs).toHaveLength(1);
    await get(b, id, '?format=docx&lang=en');
    expect(b.docxDocs).toHaveLength(2);
    await get(b, id, '?format=zip');
    await get(b, id, '?format=zip&preset=notebooklm');
    expect(b.zipCalls).toHaveLength(1);
    await get(b, id, '?format=pdf');
    await get(b, id, '?format=pdf');
    expect(b.pdfHtml).toHaveLength(1);
  });

  it('notes regeneration invalidates the cached export', async () => {
    const b = await boot();
    const { id, session } = await meeting(b);
    await get(b, id, '?format=docx');
    await get(b, id, '?format=docx');
    expect(b.docxDocs).toHaveLength(1);
    expect(b.app.context.exports.cache.size).toBe(1);
    const regen = await fetch(`${b.app.url}/api/sessions/${id}/notes`, { method: 'POST' });
    expect(regen.status).toBe(202);
    await session.settled();
    await get(b, id, '?format=docx');
    expect(b.docxDocs).toHaveLength(2);
    expect(b.app.context.exports.cache.size).toBe(1); // stale entry evicted, not kept next to the new one
  });

  it('active sessions are never cached', async () => {
    const b = await boot();
    const { id } = await meeting(b, false);
    await get(b, id, '?format=docx');
    await get(b, id, '?format=docx');
    expect(b.docxDocs).toHaveLength(2);
    expect(b.app.context.exports.cache.size).toBe(0);
  });
});

describe('GET /export: PDF failures', () => {
  it('503 retryable with Retry-After when the render exceeds PDF_RENDER_TIMEOUT_MS; the renderer is aborted', async () => {
    let aborted = false;
    const never: PdfRenderer = {
      render: (_html, signal) =>
        new Promise<Buffer>(() => {
          signal.addEventListener('abort', () => (aborted = true));
        }),
    };
    const b = await boot({ renderer: never, env: { PDF_RENDER_TIMEOUT_MS: '1000' } });
    const { id } = await meeting(b);
    const res = await get(b, id, '?format=pdf');
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBe('5');
    expect(await errorOf(res)).toMatchObject({ code: 'INTERNAL_ERROR', retryable: true });
    expect(aborted).toBe(true);
    // not cached: the next request renders again
    expect(b.app.context.exports.cache.size).toBe(0);
  }, 10_000);

  it('503 non-retryable without Chromium, DOCX and ZIP still work', async () => {
    const b = await boot({ renderer: null });
    const { id } = await meeting(b);
    const res = await get(b, id, '?format=pdf');
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBeNull();
    expect(await errorOf(res)).toMatchObject({ code: 'INTERNAL_ERROR', retryable: false, message: 'PDF export is not available on this server' });
    expect((await get(b, id, '?format=docx')).status).toBe(200);
    expect((await get(b, id, '?format=zip')).status).toBe(200);
  });

  it('a renderer crash answers 500 without leaking its message into the response or the logs', async () => {
    const b = await boot({ renderer: { render: () => Promise.reject(new Error(`boom ${SECRET_TEXT}`)) } });
    const { id } = await meeting(b);
    const res = await get(b, id, '?format=pdf');
    expect(res.status).toBe(500);
    expect(JSON.stringify(await res.json())).not.toContain(SECRET_TEXT);
    expect(b.logLines.join('\n')).not.toContain(SECRET_TEXT);
  });
});

describe('GET /export: error mapping by type', () => {
  it('Chromium found but cannot launch: 503 non-retryable with the same public message, no Retry-After', async () => {
    const b = await boot({ renderer: { render: () => Promise.reject(new PdfLaunchError()) } });
    const { id } = await meeting(b);
    const res = await get(b, id, '?format=pdf');
    expect(res.status).toBe(503);
    expect(res.headers.get('retry-after')).toBeNull();
    expect(await errorOf(res)).toEqual({ code: 'INTERNAL_ERROR', retryable: false, message: 'PDF export is not available on this server' });
  });

  it('an unexpected error is 500 non-retryable and never leaks its message', async () => {
    const b = await boot({ renderer: { render: () => Promise.reject(new Error('/secret/path/chrome failed')) } });
    const { id } = await meeting(b);
    const res = await get(b, id, '?format=pdf');
    expect(res.status).toBe(500);
    expect(await errorOf(res)).toMatchObject({ code: 'INTERNAL_ERROR', retryable: false, message: 'Internal server error.' });
    expect(b.logLines.join('\n')).not.toContain('/secret/path');
  });

  it('queue full: concurrency 2 + 8 waiting, the 11th request is answered at once with retryable 503', async () => {
    let started = 0;
    const never: PdfRenderer = { render: () => new Promise<Buffer>(() => { started++; }) };
    const b = await boot({ renderer: never, env: { PDF_RENDER_TIMEOUT_MS: '3000' } });
    const { id } = await meeting(b, false); // active session: no cache, no in-flight sharing
    const pending = Array.from({ length: 10 }, () => get(b, id, '?format=pdf'));
    await tick();
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    const extra = await get(b, id, '?format=pdf');
    expect(Date.now() - t0).toBeLessThan(1500);
    expect(extra.status).toBe(503);
    expect(extra.headers.get('retry-after')).toBe('5');
    expect(await errorOf(extra)).toMatchObject({ code: 'INTERNAL_ERROR', retryable: true });
    expect(started).toBe(2); // only the two jobs holding a slot ever reached the renderer
    for (const res of await Promise.all(pending)) {
      expect(res.status).toBe(503);
      expect(res.headers.get('retry-after')).toBe('5');
    }
  }, 15_000);
});

describe('GET /export: logging', () => {
  it('logs one info line per export with metadata and never the transcript text', async () => {
    const b = await boot();
    const { id } = await meeting(b);
    await get(b, id, '?format=docx&lang=tr');
    await get(b, id, '?format=docx&lang=tr');
    await get(b, id, '?format=pdf');
    const lines = b.logLines.map((l) => JSON.parse(l) as Record<string, unknown>);
    const exports = lines.filter((l) => l.msg === 'export');
    expect(exports).toHaveLength(3);
    expect(exports[0]).toMatchObject({ level: 'info', sessionId: id, format: 'docx', lang: 'tr', include: 'notes,transcript', bytes: 10, cacheHit: false });
    expect(exports[1]).toMatchObject({ cacheHit: true });
    expect(typeof exports[0]!.durationMs).toBe('number');
    expect(b.logLines.join('\n')).not.toContain('Gizli');
  });
});
