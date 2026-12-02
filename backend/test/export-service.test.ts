import { describe, expect, it } from 'vitest';
import { createLogger } from '../src/log';
import { ExportService, type ExportRequest } from '../src/export/service';
import { PdfTimeoutError, type PdfRenderer } from '../src/export/pdf-renderer';
import { SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

const log = createLogger({ level: 'error', sink: () => {} });
const view = () => sampleView({ finalNotes: [SAMPLE_NOTES_TR] });
const req = (format: ExportRequest['format'] = 'docx'): ExportRequest => ({ format, lang: 'all', include: ['transcript'], preset: format === 'zip' ? 'notebooklm' : null });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('ExportService in-flight deduplication', () => {
  it('parallel identical requests for an ended session call the builder once', async () => {
    let calls = 0;
    const svc = new ExportService({
      log,
      pdfRenderTimeoutMs: 5000,
      builders: { docx: async () => (calls++, await wait(30), Buffer.from('x')) },
    });
    const results = await Promise.all(Array.from({ length: 6 }, () => svc.export(view(), req())));
    expect(calls).toBe(1);
    expect(results.every((r) => r.body.toString() === 'x')).toBe(true);
    await svc.export(view(), req()); // now from the cache
    expect(calls).toBe(1);
  });

  it('a failure is shared by the waiting requests but not cached or kept in flight', async () => {
    let calls = 0;
    const svc = new ExportService({
      log,
      pdfRenderTimeoutMs: 5000,
      builders: { docx: async () => { calls++; await wait(20); if (calls === 1) throw new Error('boom'); return Buffer.from('ok'); } },
    });
    const first = await Promise.allSettled([svc.export(view(), req()), svc.export(view(), req())]);
    expect(first.map((r) => r.status)).toEqual(['rejected', 'rejected']);
    expect(calls).toBe(1);
    expect((await svc.export(view(), req())).body.toString()).toBe('ok');
    expect(calls).toBe(2);
  });

  it('active sessions are not deduplicated', async () => {
    let calls = 0;
    const svc = new ExportService({ log, pdfRenderTimeoutMs: 5000, builders: { docx: async () => (calls++, await wait(20), Buffer.from('x')) } });
    const v = sampleView({ state: 'active' as never });
    await Promise.all([svc.export(v, req()), svc.export(v, req())]);
    expect(calls).toBe(2);
  });
});

describe('ExportService PDF queue', () => {
  it('builds the HTML (fonts) only when a job owns a slot; timeout is counted from queue entry and aborts', async () => {
    let fontLoads = 0;
    const signals: AbortSignal[] = [];
    const renderer: PdfRenderer = { render: (_h, signal) => (signals.push(signal), new Promise<Buffer>(() => {})) };
    const svc = new ExportService({
      log,
      pdfRenderTimeoutMs: 150,
      renderer,
      fontCss: () => (fontLoads++, ''),
      pdfConcurrency: 1,
      pdfMaxWaiting: 1,
    });
    const v = sampleView({ state: 'active' as never });
    const results = await Promise.allSettled([svc.export(v, req('pdf')), svc.export(v, req('pdf')), svc.export(v, req('pdf'))]);
    expect(fontLoads).toBe(1); // the waiting job never got a slot
    expect(results.map((r) => (r.status === 'rejected' ? (r.reason as Error).name : 'ok'))).toEqual(['PdfTimeoutError', 'PdfTimeoutError', 'PdfQueueFullError']);
    expect(results[0]!.status === 'rejected' && results[0]!.reason).toBeInstanceOf(PdfTimeoutError);
    expect(signals).toHaveLength(1);
    expect(signals[0]!.aborted).toBe(true);
  });
});
