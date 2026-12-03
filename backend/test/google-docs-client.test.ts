import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { buildExportDocument } from '../src/export/doc-model';
import { callWithRetry } from '../src/integrations/http';
import { ExportError } from '../src/integrations/errors';
import { buildMultipart, GoogleDocsClient, googleDocName } from '../src/integrations/google/drive';
import { signup } from './helpers/auth';
import type { RecordedRequest } from './helpers/fake-providers';
import { bootIntegrations, connect, stopIntegrations, type IntegrationHarness } from './helpers/integrations';
import { READY_INFO, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

let h: IntegrationHarness;
afterEach(async () => {
  if (h) await stopIntegrations(h);
});

// The same session and options that produce backend/test/fixtures/export/html-tr.html (export-html.test.ts "tr only").
const trOnlyView = () =>
  sampleView({
    config: { ...sampleView().config, notesLanguages: ['tr'] },
    notes: { variants: [READY_INFO.variants[0]!] },
    finalNotes: [SAMPLE_NOTES_TR],
  });
const goldenDoc = () => buildExportDocument(trOnlyView(), { lang: 'all', include: ['notes', 'transcript'], timeZone: 'UTC' });

async function setup() {
  h = await bootIntegrations();
  const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
  await connect(h.app.url, 'google-docs', ana.cookie);
  const sleeps: number[] = [];
  const client = new GoogleDocsClient({
    uploadUrl: h.fakes.endpoints.google!.uploadUrl!,
    tokens: h.app.context.integrations.tokenAccess(ana.user.id, 'google-docs'),
    retry: { sleep: async (ms) => void sleeps.push(ms) },
  });
  return { ana, client, sleeps };
}

const upload = (): RecordedRequest[] => h.fakes.google.requests.filter((r) => r.path === '/upload/drive/v3/files');

/** Splits a multipart/related body into its part bodies (as Buffers, headers removed). */
function parts(req: RecordedRequest): Array<{ headers: string; body: Buffer }> {
  const boundary = /boundary=(\S+)$/.exec(String(req.headers['content-type']))![1]!;
  const delimiter = Buffer.from(`--${boundary}`);
  const out: Array<{ headers: string; body: Buffer }> = [];
  let pos = req.body.indexOf(delimiter);
  while (pos !== -1) {
    const next = req.body.indexOf(delimiter, pos + delimiter.length);
    if (next === -1) break;
    const chunk = req.body.subarray(pos + delimiter.length + 2, next - 2); // drop CRLF before/after
    const split = chunk.indexOf('\r\n\r\n');
    out.push({ headers: chunk.subarray(0, split).toString('utf8'), body: chunk.subarray(split + 4) });
    pos = next;
  }
  return out;
}

const fail = async (p: Promise<unknown>): Promise<ExportError> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ExportError);
  return err as ExportError;
};

describe('googleDocName / buildMultipart', () => {
  it('names the Doc "<title> — <yyyy-mm-dd>" from the UTC start date', () => {
    expect(googleDocName('Sürüm planlaması', '2026-11-20T23:59:00.000Z')).toBe('Sürüm planlaması — 2026-11-20');
    expect(googleDocName('T', 'garbage')).toBe('T — 0000-00-00');
  });

  it('keeps the HTML bytes untouched and picks a boundary that is not in the payload', () => {
    const html = Buffer.from('<p>ğüşıöçİ 😀 مرحبا</p>\r\n--minuvo-x');
    const m = buildMultipart({ name: 'n', html });
    const boundary = /boundary=(\S+)$/.exec(m.contentType)![1]!;
    expect(html.includes(boundary)).toBe(false);
    expect(m.body.includes(html)).toBe(true);
  });
});

describe('GoogleDocsClient', () => {
  it('uploads multipart: metadata part, converted mimeType, parents, and HTML identical to the §13 golden', async () => {
    const { client } = await setup();
    const result = await client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z', folderId: 'folder_1-A' });
    expect(result).toEqual({ url: 'https://docs.google.com/document/d/doc1/edit' });

    const [req] = upload();
    expect(req!.query.get('uploadType')).toBe('multipart');
    expect(req!.query.get('fields')).toBe('id,webViewLink');
    expect(req!.headers.authorization).toBe('Bearer google-access-1');
    expect(String(req!.headers['content-type'])).toMatch(/^multipart\/related; boundary=\S+$/);

    const [meta, html] = parts(req!) as [{ headers: string; body: Buffer }, { headers: string; body: Buffer }];
    expect(meta.headers).toBe('Content-Type: application/json; charset=UTF-8');
    expect(JSON.parse(meta.body.toString('utf8'))).toEqual({
      name: 'Sürüm planlaması — 2026-11-20',
      mimeType: 'application/vnd.google-apps.document',
      parents: ['folder_1-A'],
    });
    expect(html.headers).toBe('Content-Type: text/html; charset=UTF-8');
    const golden = readFileSync(new URL('./fixtures/export/html-tr.html', import.meta.url));
    expect(html.body.equals(golden)).toBe(true);
  });

  it('sends no parents without a folder', async () => {
    const { client } = await setup();
    await client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z' });
    expect(JSON.parse(parts(upload()[0]!)[0]!.body.toString('utf8'))).not.toHaveProperty('parents');
  });

  it('refreshes proactively when the access token expires within 60 s', async () => {
    const { client } = await setup();
    h.fakes.google.on('POST', '/token', (req) =>
      new URLSearchParams(req.text()).get('grant_type') === 'refresh_token'
        ? { json: { access_token: 'google-access-2', expires_in: 3600 } }
        : { json: {} },
    );
    h.clock.now += 3600_000 - 30_000;
    await client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z' });
    const refresh = h.fakes.google.requests.filter((r) => r.path === '/token').at(-1)!;
    expect(Object.fromEntries(new URLSearchParams(refresh.text()))).toMatchObject({ grant_type: 'refresh_token', refresh_token: 'google-refresh-1' });
    expect(upload()).toHaveLength(1);
    expect(upload()[0]!.headers.authorization).toBe('Bearer google-access-2');
  });

  it('does not refresh while the token is still fresh', async () => {
    const { client } = await setup();
    const before = h.fakes.google.count('POST', '/token');
    await client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z' });
    expect(h.fakes.google.count('POST', '/token')).toBe(before);
  });

  it('401 → refresh → retry once with the new token', async () => {
    const { client } = await setup();
    h.fakes.google.on('POST', '/token', { json: { access_token: 'google-access-2', expires_in: 3600 } });
    h.fakes.google.on('POST', '/upload/drive/v3/files', (req) =>
      req.headers.authorization === 'Bearer google-access-2' ? { json: { id: 'd', webViewLink: 'https://docs.google.com/d' } } : { status: 401 },
    );
    expect((await client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z' })).url).toBe('https://docs.google.com/d');
    expect(upload()).toHaveLength(2);
  });

  it('401 → refresh → 401 → INTEGRATION_AUTH_FAILED and needs_reauth', async () => {
    const { ana, client } = await setup();
    h.fakes.google.on('POST', '/token', { json: { access_token: 'google-access-2', expires_in: 3600 } });
    h.fakes.google.on('POST', '/upload/drive/v3/files', { status: 401 });
    expect(await fail(client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z' }))).toMatchObject({ code: 'INTEGRATION_AUTH_FAILED', retryable: false });
    expect(upload()).toHaveLength(2);
    expect(h.app.context.integrations.store.find(ana.user.id, 'google-docs')!.status).toBe('needs_reauth');
  });

  it('401 and the refresh is rejected (invalid_grant) → INTEGRATION_AUTH_FAILED and needs_reauth', async () => {
    const { ana, client } = await setup();
    h.fakes.google.on('POST', '/token', { status: 400, json: { error: 'invalid_grant' } });
    h.fakes.google.on('POST', '/upload/drive/v3/files', { status: 401 });
    expect(await fail(client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z' }))).toMatchObject({ code: 'INTEGRATION_AUTH_FAILED' });
    expect(upload()).toHaveLength(1);
    expect(h.app.context.integrations.store.find(ana.user.id, 'google-docs')!.status).toBe('needs_reauth');
  });

  it('429/5xx: exponential backoff 1 s, 2 s, at most 3 tries, then a retryable failure', async () => {
    const { client, sleeps } = await setup();
    h.fakes.google.on('POST', '/upload/drive/v3/files', { status: 503 });
    expect(await fail(client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z' }))).toMatchObject({ code: 'EXPORT_FAILED', retryable: true, httpStatus: 503 });
    expect(upload()).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('recovers when the second try succeeds', async () => {
    const { client, sleeps } = await setup();
    let n = 0;
    h.fakes.google.on('POST', '/upload/drive/v3/files', () => (++n === 1 ? { status: 429 } : { json: { id: 'd', webViewLink: 'https://docs.google.com/d' } }));
    await client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z' });
    expect(sleeps).toEqual([1000]);
  });

  it('a 404 (unknown folder) fails at once and is not retryable', async () => {
    const { client, sleeps } = await setup();
    h.fakes.google.on('POST', '/upload/drive/v3/files', { status: 404 });
    expect(await fail(client.exportDocument(goldenDoc(), { startedAt: '2026-11-20T14:03:00.000Z', folderId: 'nope' }))).toMatchObject({ code: 'EXPORT_FAILED', retryable: false });
    expect(upload()).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });
});

describe('GoogleDocsClient: 403 rate limits and result url', () => {
  const START = { startedAt: '2026-11-20T14:03:00.000Z' };
  const forbidden = (reason: string) => ({ status: 403, json: { error: { code: 403, errors: [{ reason }], status: 'PERMISSION_DENIED' } } });

  it.each(['rateLimitExceeded', 'userRateLimitExceeded'])('403 %s is backed off like 429, then retryable', async (reason) => {
    const { client, sleeps } = await setup();
    h.fakes.google.on('POST', '/upload/drive/v3/files', forbidden(reason));
    expect(await fail(client.exportDocument(goldenDoc(), START))).toMatchObject({ code: 'EXPORT_FAILED', retryable: true, httpStatus: 403 });
    expect(upload()).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('403 rateLimitExceeded that recovers succeeds', async () => {
    const { client } = await setup();
    let n = 0;
    h.fakes.google.on('POST', '/upload/drive/v3/files', () => (++n === 1 ? forbidden('rateLimitExceeded') : { json: { id: 'd', webViewLink: 'https://docs.google.com/d' } }));
    expect((await client.exportDocument(goldenDoc(), START)).url).toBe('https://docs.google.com/d');
  });

  it('other 403s (forbidden, unparseable body) are not retryable', async () => {
    const { client, sleeps } = await setup();
    h.fakes.google.on('POST', '/upload/drive/v3/files', forbidden('forbidden'));
    expect(await fail(client.exportDocument(goldenDoc(), START))).toMatchObject({ code: 'EXPORT_FAILED', retryable: false, httpStatus: 403 });
    h.fakes.google.on('POST', '/upload/drive/v3/files', { status: 403 });
    expect(await fail(client.exportDocument(goldenDoc(), START))).toMatchObject({ retryable: false });
    expect(sleeps).toEqual([]);
    expect(upload()).toHaveLength(2);
  });

  it('Retry-After above the cap on a 429 fails at once (retryable) without sleeping', async () => {
    const { client, sleeps } = await setup();
    h.fakes.google.on('POST', '/upload/drive/v3/files', { status: 429, headers: { 'Retry-After': '86400' } });
    expect(await fail(client.exportDocument(goldenDoc(), START))).toMatchObject({ retryable: true, httpStatus: 429 });
    expect(sleeps).toEqual([]);
  });

  it('only an https webViewLink is accepted', async () => {
    const { client } = await setup();
    for (const link of ['javascript:alert(1)', 'http://docs.google.com/d', 'x']) {
      h.fakes.google.on('POST', '/upload/drive/v3/files', { json: { id: 'd', webViewLink: link } });
      expect(await fail(client.exportDocument(goldenDoc(), START))).toMatchObject({ code: 'EXPORT_FAILED' });
    }
  });
});

// Goes through the same error mapping as the export clients.
const exportCall = (access: ReturnType<IntegrationHarness['app']['context']['integrations']['tokenAccess']>) =>
  callWithRetry({ sleep: async () => {} }, access, async () => new Response('{}', { status: 401 }));

describe('token refresh races (compare-and-swap)', () => {
  it('a reconnect during a refresh keeps the new connection untouched and not needs_reauth', async () => {
    const { ana } = await setup();
    const svc = h.app.context.integrations;
    const access = svc.tokenAccess(ana.user.id, 'google-docs');
    await access.get(false);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    h.fakes.google.on('POST', '/token', async (req) => {
      if (new URLSearchParams(req.text()).get('grant_type') === 'refresh_token') await gate;
      return { json: { access_token: 'google-access-NEW', refresh_token: 'google-refresh-NEW', expires_in: 3600 } };
    });
    const exportAccess = svc.tokenAccess(ana.user.id, 'google-docs');
    const refreshing = exportCall(exportAccess).then(() => null, (e: unknown) => e);
    await new Promise((r) => setTimeout(r, 50));
    // the user reconnects while the refresh is in flight
    const cookie = ana.cookie;
    await connect(h.app.url, 'google-docs', cookie, 'code-2');
    const reconnected = svc.store.find(ana.user.id, 'google-docs')!;
    release();
    expect(await refreshing).toMatchObject({ name: 'ExportError', code: 'EXPORT_FAILED', retryable: true, message: 'The connection changed during the export; try again.' });
    expect(svc.refreshCount).toBe(0);
    const after = svc.store.find(ana.user.id, 'google-docs')!;
    expect(after.tokenCiphertext).toBe(reconnected.tokenCiphertext);
    expect(after.status).toBe('connected');
    // a late "provider rejected the token" from the old job does not mark the new connection either
    access.fail();
    expect(svc.store.find(ana.user.id, 'google-docs')!.status).toBe('connected');
  });

  it('a refresh after a disconnect does not resurrect or touch anything', async () => {
    const { ana } = await setup();
    const svc = h.app.context.integrations;
    const access = svc.tokenAccess(ana.user.id, 'google-docs');
    await access.get(false);
    svc.store.delete(ana.user.id, 'google-docs');
    access.fail();
    expect(svc.store.find(ana.user.id, 'google-docs')).toBeNull();
  });
});

describe('refresh failure bookkeeping', () => {
  it('a failed refresh (provider not configured, provider error) leaves nothing in the refreshing map', async () => {
    const { ana } = await setup();
    const svc = h.app.context.integrations;
    h.fakes.google.on('POST', '/token', { status: 500 });
    await expect(svc.accessToken(ana.user.id, 'google-docs', { forceRefresh: true })).rejects.toBeDefined();
    expect(svc.refreshCount).toBe(0);
    (svc as unknown as { providers: Map<string, unknown> }).providers.delete('google-docs');
    await expect(svc.accessToken(ana.user.id, 'google-docs', { forceRefresh: true })).rejects.toMatchObject({ name: 'ProviderNotConfiguredError' });
    expect(svc.refreshCount).toBe(0);
  });
});
