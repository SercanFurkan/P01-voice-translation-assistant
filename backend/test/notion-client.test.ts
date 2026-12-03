import { afterEach, describe, expect, it } from 'vitest';
import { buildExportDocument } from '../src/export/doc-model';
import { ExportError } from '../src/integrations/errors';
import { Throttle } from '../src/integrations/http';
import { NotionClient } from '../src/integrations/notion/client';
import { signup } from './helpers/auth';
import { bootIntegrations, connect, stopIntegrations, type IntegrationHarness } from './helpers/integrations';
import { READY_INFO, SAMPLE_NOTES_TR, sampleView } from './helpers/sample';

let h: IntegrationHarness;
afterEach(async () => {
  if (h) await stopIntegrations(h);
});

const PARENT = '01234567-89ab-cdef-0123-456789abcdef';

async function setup(opts: { refreshToken?: boolean } = {}) {
  h = await bootIntegrations();
  if (opts.refreshToken) h.fakes.notion.on('POST', '/v1/oauth/token', { json: { access_token: 'notion-access-1', refresh_token: 'notion-refresh-1', workspace_name: 'WS' } });
  const ana = await signup(h.app.url, 'Ana', 'ana@example.com');
  await connect(h.app.url, 'notion', ana.cookie);
  const sleeps: number[] = [];
  const client = new NotionClient({
    apiBase: h.fakes.notion.url,
    tokens: h.app.context.integrations.tokenAccess(ana.user.id, 'notion'),
    retry: { sleep: async (ms) => void sleeps.push(ms) },
  });
  return { ana, client, sleeps };
}

const doc = (segments = sampleView().segments) =>
  buildExportDocument(sampleView({ segments, notes: { variants: [READY_INFO.variants[0]!] }, finalNotes: [SAMPLE_NOTES_TR] }), { lang: 'tr', include: ['notes', 'transcript'], timeZone: 'UTC' });

const manySegments = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ ...sampleView().segments[0]!, id: `seg-${String(i + 1).padStart(6, '0')}`, index: i, text: `Cümle ${i}`, translation: null }));

const failure = async (p: Promise<unknown>): Promise<ExportError> => {
  const err = await p.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(ExportError);
  return err as ExportError;
};

describe('NotionClient', () => {
  it('creates the page under the parent with Bearer auth and returns its URL', async () => {
    const { client } = await setup();
    const result = await client.exportDocument(doc(), PARENT);
    expect(result).toEqual({ url: 'https://www.notion.so/fake-page' });
    const req = h.fakes.notion.requests.find((r) => r.path === '/v1/pages')!;
    expect(req.headers.authorization).toBe('Bearer notion-access-1');
    expect(req.headers['notion-version']).toBe('2022-06-28');
    const body = req.json();
    expect(body.parent).toEqual({ page_id: PARENT });
    expect(body.properties.title.title[0].text.content).toBe('Sürüm planlaması');
    expect(body.children.at(-1).type).toBe('toggle');
    expect(h.fakes.notion.count('POST', '/v1/search')).toBe(0);
  });

  it('creates, then appends the remaining chunks in order, toggle overflow to the toggle id', async () => {
    const { client } = await setup();
    h.fakes.notion.on('PATCH', '/v1/blocks/aaaaaaaa-0000-0000-0000-000000000001/children', { json: { results: [{ id: 'cccccccc-0000-0000-0000-000000000009', type: 'toggle' }] } });
    h.fakes.notion.on('PATCH', '/v1/blocks/cccccccc-0000-0000-0000-000000000009/children', { json: { results: [] } });
    await client.exportDocument(doc(manySegments(250)), PARENT);
    const calls = h.fakes.notion.requests.filter((r) => r.path.startsWith('/v1/pages') || r.path.startsWith('/v1/blocks'));
    expect(calls.map((r) => `${r.method} ${r.path}`)).toEqual([
      'POST /v1/pages',
      'PATCH /v1/blocks/aaaaaaaa-0000-0000-0000-000000000001/children',
      'PATCH /v1/blocks/cccccccc-0000-0000-0000-000000000009/children',
      'PATCH /v1/blocks/cccccccc-0000-0000-0000-000000000009/children',
    ]);
    expect(calls[0]!.json().children.every((b: { type: string }) => b.type !== 'toggle')).toBe(true);
    const toggleHead = calls[1]!.json().children;
    expect(toggleHead).toHaveLength(1);
    expect(toggleHead[0].toggle.children).toHaveLength(100);
    const rest = [...calls[2]!.json().children, ...calls[3]!.json().children].map((b: any) => b.paragraph.rich_text[0].text.content);
    const first = toggleHead[0].toggle.children.map((b: any) => b.paragraph.rich_text[0].text.content);
    expect([...first, ...rest]).toEqual(Array.from({ length: 250 }, (_, i) => `[00:00:05] Cümle ${i}`));
  });

  it('honours Retry-After on 429 (fake sleep records the wait), then succeeds', async () => {
    const { client, sleeps } = await setup();
    let n = 0;
    h.fakes.notion.on('POST', '/v1/pages', () => (++n === 1 ? { status: 429, headers: { 'Retry-After': '3' } } : { json: { id: 'aaaaaaaa-0000-0000-0000-0000000000a1', url: 'https://notion.so/p1' } }));
    expect((await client.exportDocument(doc(), PARENT)).url).toBe('https://notion.so/p1');
    expect(sleeps).toEqual([3000]);
    expect(n).toBe(2);
  });

  it('defaults to 1 s without Retry-After and backs off 1 s, 2 s on 5xx; 3 attempts then a retryable failure', async () => {
    const { client, sleeps } = await setup();
    h.fakes.notion.on('POST', '/v1/pages', { status: 503 });
    const err = await failure(client.exportDocument(doc(), PARENT));
    expect(err).toMatchObject({ code: 'EXPORT_FAILED', retryable: true, httpStatus: 503 });
    expect(sleeps).toEqual([1000, 2000]);
    expect(h.fakes.notion.count('POST', '/v1/pages')).toBe(3);

    sleeps.length = 0;
    h.fakes.notion.on('POST', '/v1/pages', { status: 429 });
    await failure(client.exportDocument(doc(), PARENT));
    expect(sleeps).toEqual([1000, 1000]);
  });

  it('other 4xx fail at once and are not retryable', async () => {
    const { client, sleeps } = await setup();
    h.fakes.notion.on('POST', '/v1/pages', { status: 400, json: { message: 'validation_error SECRET-BODY' } });
    const err = await failure(client.exportDocument(doc(), PARENT));
    expect(err).toMatchObject({ code: 'EXPORT_FAILED', retryable: false, httpStatus: 400 });
    expect(err.message).not.toContain('SECRET-BODY');
    expect(sleeps).toEqual([]);
    expect(h.fakes.notion.count('POST', '/v1/pages')).toBe(1);
  });

  it('401 without a refresh token → INTEGRATION_AUTH_FAILED and the row becomes needs_reauth', async () => {
    const { ana, client } = await setup();
    h.fakes.notion.on('POST', '/v1/pages', { status: 401 });
    const err = await failure(client.exportDocument(doc(), PARENT));
    expect(err).toMatchObject({ code: 'INTEGRATION_AUTH_FAILED', retryable: false });
    expect(h.app.context.integrations.store.find(ana.user.id, 'notion')!.status).toBe('needs_reauth');
    expect(h.fakes.notion.count('POST', '/v1/pages')).toBe(1);
  });

  it('401 with a refresh token: refreshes once and retries with the new token', async () => {
    const { ana, client } = await setup({ refreshToken: true });
    h.fakes.notion.on('POST', '/v1/oauth/token', (req) =>
      req.json().grant_type === 'refresh_token' ? { json: { access_token: 'notion-access-2', refresh_token: 'notion-refresh-2' } } : { json: {} },
    );
    h.fakes.notion.on('POST', '/v1/pages', (req) =>
      req.headers.authorization === 'Bearer notion-access-2' ? { json: { id: 'aaaaaaaa-0000-0000-0000-0000000000a1', url: 'https://notion.so/p1' } } : { status: 401 },
    );
    expect((await client.exportDocument(doc(), PARENT)).url).toBe('https://notion.so/p1');
    const refresh = h.fakes.notion.requests.filter((r) => r.path === '/v1/oauth/token').at(-1)!;
    expect(refresh.json()).toEqual({ grant_type: 'refresh_token', refresh_token: 'notion-refresh-1' });
    expect(h.app.context.integrations.store.find(ana.user.id, 'notion')!.status).toBe('connected');
  });

  it('401 again after a refresh → needs_reauth', async () => {
    const { ana, client } = await setup({ refreshToken: true });
    h.fakes.notion.on('POST', '/v1/oauth/token', { json: { access_token: 'notion-access-2' } });
    h.fakes.notion.on('POST', '/v1/pages', { status: 401 });
    expect(await failure(client.exportDocument(doc(), PARENT))).toMatchObject({ code: 'INTEGRATION_AUTH_FAILED' });
    expect(h.app.context.integrations.store.find(ana.user.id, 'notion')!.status).toBe('needs_reauth');
  });

  it('without a parent page uses the first search result', async () => {
    const { client } = await setup();
    await client.exportDocument(doc());
    const search = h.fakes.notion.requests.find((r) => r.path === '/v1/search')!;
    expect(search.json()).toEqual({ filter: { property: 'object', value: 'page' }, page_size: 1 });
    expect(h.fakes.notion.requests.find((r) => r.path === '/v1/pages')!.json().parent).toEqual({ page_id: 'bbbbbbbb-0000-0000-0000-000000000002' });
  });

  it('no shared page → EXPORT_FAILED "Share a Notion page with Minuvo first." (not retryable), nothing created', async () => {
    const { client } = await setup();
    h.fakes.notion.on('POST', '/v1/search', { json: { results: [] } });
    const err = await failure(client.exportDocument(doc()));
    expect(err).toMatchObject({ code: 'EXPORT_FAILED', retryable: false, message: 'Share a Notion page with Minuvo first.' });
    expect(h.fakes.notion.count('POST', '/v1/pages')).toBe(0);
  });

  it('a network failure is retried and then reported as retryable', async () => {
    const { ana, client, sleeps } = await setup();
    const dead = new NotionClient({
      apiBase: 'http://127.0.0.1:1',
      tokens: h.app.context.integrations.tokenAccess(ana.user.id, 'notion'),
      retry: { sleep: async (ms) => void sleeps.push(ms) },
    });
    expect(await failure(dead.exportDocument(doc(), PARENT))).toMatchObject({ code: 'EXPORT_FAILED', retryable: true });
    expect(sleeps).toEqual([1000, 2000]);
    void client;
  });
});

describe('Throttle', () => {
  it('spaces request starts by the minimum gap (334 ms ≈ 3 requests/s)', async () => {
    let now = 1000;
    const sleeps: number[] = [];
    const t = new Throttle(334, () => now, async (ms) => {
      sleeps.push(ms);
      now += ms;
    });
    await t.wait();
    await t.wait();
    await t.wait();
    expect(sleeps).toEqual([334, 334]);
    now += 1000;
    await t.wait();
    expect(sleeps).toHaveLength(2);
  });
});

describe('NotionClient: response hardening and Retry-After cap', () => {
  const PAGE_ID = 'aaaaaaaa-0000-0000-0000-000000000001';

  it('Retry-After above the cap (86400, an HTTP date, garbage) never sleeps long: capped failure or default wait', async () => {
    const { client, sleeps } = await setup();
    h.fakes.notion.on('POST', '/v1/pages', { status: 429, headers: { 'Retry-After': '86400' } });
    expect(await failure(client.exportDocument(doc(), PARENT))).toMatchObject({ code: 'EXPORT_FAILED', retryable: true, httpStatus: 429 });
    expect(sleeps).toEqual([]);
    expect(h.fakes.notion.count('POST', '/v1/pages')).toBe(1);

    const future = new Date(Date.now() + 3_600_000).toUTCString();
    h.fakes.notion.on('POST', '/v1/pages', { status: 429, headers: { 'Retry-After': future } });
    expect(await failure(client.exportDocument(doc(), PARENT))).toMatchObject({ retryable: true, httpStatus: 429 });
    expect(sleeps).toEqual([]);

    h.fakes.notion.on('POST', '/v1/pages', { status: 429, headers: { 'Retry-After': 'soon-ish' } });
    await failure(client.exportDocument(doc(), PARENT));
    expect(sleeps).toEqual([1000, 1000]);
    expect(Math.max(...sleeps)).toBeLessThanOrEqual(30_000);
  });

  it('Retry-After exactly at the cap is honoured', async () => {
    const { client, sleeps } = await setup();
    let n = 0;
    h.fakes.notion.on('POST', '/v1/pages', () => (++n === 1 ? { status: 429, headers: { 'Retry-After': '30' } } : { json: { id: PAGE_ID, url: 'https://notion.so/p' } }));
    await client.exportDocument(doc(), PARENT);
    expect(sleeps).toEqual([30_000]);
  });

  it('page ids from responses must be UUIDs before they go into a URL path', async () => {
    const { client } = await setup();
    h.fakes.notion.on('POST', '/v1/pages', { json: { id: '../../v1/users/me', url: 'https://notion.so/p' } });
    expect(await failure(client.exportDocument(doc(), PARENT))).toMatchObject({ code: 'EXPORT_FAILED' });
    expect(h.fakes.notion.requests.some((r) => r.method === 'PATCH')).toBe(false);
  });

  it('result urls must be https', async () => {
    const { client } = await setup();
    for (const url of ['javascript:alert(1)', 'http://notion.so/p', 'not a url', 42]) {
      h.fakes.notion.on('POST', '/v1/pages', { json: { id: PAGE_ID, url } });
      expect(await failure(client.exportDocument(doc(), PARENT))).toMatchObject({ code: 'EXPORT_FAILED' });
    }
  });

  it('the toggle id comes from the LAST appended result and must be a toggle', async () => {
    const { client } = await setup();
    const TOGGLE = 'cccccccc-0000-0000-0000-000000000009';
    const path = `/v1/blocks/${PAGE_ID}/children`;
    h.fakes.notion.on('PATCH', path, { json: { results: [{ id: PAGE_ID, type: 'paragraph' }, { id: TOGGLE, type: 'toggle' }] } });
    h.fakes.notion.on('PATCH', `/v1/blocks/${TOGGLE}/children`, { json: { results: [] } });
    await client.exportDocument(doc(manySegments(250)), PARENT);
    expect(h.fakes.notion.count('PATCH', `/v1/blocks/${TOGGLE}/children`)).toBe(2);

    h.fakes.notion.on('PATCH', path, { json: { results: [{ id: TOGGLE, type: 'paragraph' }] } });
    expect(await failure(client.exportDocument(doc(manySegments(250)), PARENT))).toMatchObject({ code: 'EXPORT_FAILED' });
  });
});
