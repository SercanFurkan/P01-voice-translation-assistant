import { request } from 'node:http';
import { afterEach, describe, expect, it } from 'vitest';
import type { AccountExportFile, ApiErrorResponse, Glossary, GlossariesResponse, GlossaryResponse } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { createFakeServices } from './helpers/fake-services';
import { FakeStt } from './helpers/fakes';
import { signup, type Account } from './helpers/auth';
import { TestClient, startMessage } from './helpers/ws-client';

const apps: RunningApp[] = [];
const clients: TestClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const a of apps.splice(0)) await a.close();
});

interface Reply {
  status: number;
  json: unknown;
  text: string;
  headers: Record<string, string | string[] | undefined>;
}

/** Plain http client (fetch would not let tests set Origin or send odd bodies). */
function send(app: RunningApp, method: string, path: string, opts: { headers?: Record<string, string>; body?: string | Buffer } = {}): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const req = request(`${app.url}${path}`, { method, headers: opts.headers }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: unknown = null;
        try {
          json = JSON.parse(text);
        } catch {
          /* not JSON */
        }
        resolve({ status: res.statusCode ?? 0, json, text, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(opts.body);
  });
}

const JSON_H = (account?: Account, extra: Record<string, string> = {}) => ({ 'Content-Type': 'application/json', ...(account ? { cookie: account.cookie } : {}), ...extra });
const body = (v: unknown) => (typeof v === 'string' ? v : JSON.stringify(v));
const create = (app: RunningApp, account: Account | undefined, payload: unknown, headers = JSON_H(account)) =>
  send(app, 'POST', '/api/glossaries', { headers, body: body(payload) });
const get = (app: RunningApp, id: string, account?: Account, query = '') =>
  send(app, 'GET', `/api/glossaries/${id}${query}`, { headers: account ? { cookie: account.cookie } : {} });
const put = (app: RunningApp, id: string, account: Account | undefined, payload: unknown, headers = JSON_H(account)) =>
  send(app, 'PUT', `/api/glossaries/${id}`, { headers, body: body(payload) });
const del = (app: RunningApp, id: string, account?: Account, headers: Record<string, string> = {}) =>
  send(app, 'DELETE', `/api/glossaries/${id}`, { headers: { ...(account ? { cookie: account.cookie } : {}), ...headers } });
const code = (r: Reply) => (r.json as ApiErrorResponse).error.code;
const glossaryOf = (r: Reply) => (r.json as GlossaryResponse).glossary;

const ENTRIES = [
  { term: 'Ar-Ge', translations: { en: 'R&D' } },
  { term: 'Minuvo', doNotTranslate: true, note: 'product' },
];

async function boot(env: Record<string, string | undefined> = {}) {
  const app = await startTestApp({ MOCK_MODE: 'true', AUTH_REQUIRED: 'true', ...env }, createFakeServices({ stt: new FakeStt() }));
  apps.push(app);
  const ana = await signup(app.url, 'Ana', 'ana@example.com');
  const ben = await signup(app.url, 'Ben', 'ben@example.com');
  return { app, ana, ben };
}

describe('glossary REST: create, read, update, delete', () => {
  it('full life cycle with exact bodies', async () => {
    const { app, ana } = await boot();
    const made = await create(app, ana, { name: '  Product  terms ', entries: ENTRIES });
    expect(made.status).toBe(201);
    const g = glossaryOf(made);
    expect(g).toMatchObject({ name: 'Product terms', ownerId: ana.user.id, entries: [{ term: 'Ar-Ge', translations: { en: 'R&D' } }, { term: 'Minuvo', translations: {}, doNotTranslate: true, note: 'product' }] });
    expect(g.id).toMatch(/^[0-9a-f-]{36}$/);

    const list = (await send(app, 'GET', '/api/glossaries', { headers: { cookie: ana.cookie } })).json as GlossariesResponse;
    expect(list.glossaries).toEqual([{ id: g.id, name: 'Product terms', entryCount: 2, createdAt: g.createdAt, updatedAt: g.updatedAt }]);
    expect(JSON.stringify(list)).not.toContain('Ar-Ge'); // the list carries no entries

    expect(glossaryOf(await get(app, g.id, ana))).toEqual(g);

    const updated = await put(app, g.id, ana, { name: 'Renamed', entries: [{ term: 'Sprint', translations: { tr: 'sprint' } }] });
    expect(updated.status).toBe(200);
    expect(glossaryOf(updated)).toMatchObject({ id: g.id, name: 'Renamed', createdAt: g.createdAt, entries: [{ term: 'Sprint', translations: { tr: 'sprint' } }] });
    expect(glossaryOf(await get(app, g.id, ana)).entries).toHaveLength(1);

    expect((await del(app, g.id, ana)).status).toBe(204);
    expect((await get(app, g.id, ana)).status).toBe(404);
    expect((await del(app, g.id, ana)).status).toBe(404);
  });

  it('answers every response with no-store (private data)', async () => {
    const { app, ana } = await boot();
    const made = await create(app, ana, { name: 'a', entries: ENTRIES });
    expect(made.headers['cache-control']).toContain('no-store');
  });
});

describe('glossary REST: access matrix', () => {
  it('another user gets 404 on get, put and delete, and the glossary stays untouched', async () => {
    const { app, ana, ben } = await boot();
    const g = glossaryOf(await create(app, ana, { name: 'Ana only', entries: ENTRIES }));
    for (const r of [await get(app, g.id, ben), await get(app, g.id, ben, '?format=csv'), await put(app, g.id, ben, { name: 'x', entries: ENTRIES }), await del(app, g.id, ben)]) {
      expect(r.status).toBe(404);
      expect(code(r)).toBe('NOT_FOUND');
    }
    expect(glossaryOf(await get(app, g.id, ana)).name).toBe('Ana only');
    const list = (await send(app, 'GET', '/api/glossaries', { headers: { cookie: ben.cookie } })).json as GlossariesResponse;
    expect(list.glossaries).toEqual([]);
  });

  it('the 404 of a foreign glossary equals the 404 of an unknown id (no existence oracle)', async () => {
    const { app, ana, ben } = await boot();
    const g = glossaryOf(await create(app, ana, { name: 'a', entries: ENTRIES }));
    const foreign = await get(app, g.id, ben);
    const unknown = await get(app, '00000000-0000-4000-8000-000000000000', ben);
    const malformed = await get(app, 'not-an-id', ben);
    expect(foreign.text).toBe(unknown.text);
    expect(malformed.status).toBe(404);
  });

  it('401 without a login while AUTH_REQUIRED=true, on every route', async () => {
    const { app, ana } = await boot();
    const g = glossaryOf(await create(app, ana, { name: 'a', entries: ENTRIES }));
    const replies = [
      await send(app, 'GET', '/api/glossaries'),
      await create(app, undefined, { name: 'a', entries: ENTRIES }),
      await get(app, g.id),
      await put(app, g.id, undefined, { name: 'a', entries: ENTRIES }),
      await del(app, g.id),
    ];
    for (const r of replies) expect(r.status).toBe(401);
  });

  it('AUTH_REQUIRED=false: anonymous glossaries are ownerless and visible to everyone', async () => {
    const app = await startTestApp({ MOCK_MODE: 'true', AUTH_REQUIRED: 'false' });
    apps.push(app);
    const made = await create(app, undefined, { name: 'shared', entries: ENTRIES });
    expect(made.status).toBe(201);
    expect(glossaryOf(made).ownerId).toBeNull();
    expect((await get(app, glossaryOf(made).id)).status).toBe(200);
    // a signed-in user does not see the ownerless one when listing their own ... but can still open it by id in local mode
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    expect((await get(app, glossaryOf(made).id, ana)).status).toBe(200);
  });
});

describe('glossary REST: request validation', () => {
  it.each([
    ['not JSON', 'nope'],
    ['an array body', '[]'],
    ['an unknown field', { name: 'a', entries: ENTRIES, extra: 1 }],
    ['no name', { entries: ENTRIES }],
    ['an empty name', { name: '  ', entries: ENTRIES }],
    ['a name over 80 characters', { name: 'n'.repeat(81), entries: ENTRIES }],
    ['neither entries nor csv', { name: 'a' }],
    ['both entries and csv', { name: 'a', entries: ENTRIES, csv: 'term,en\na,b\n' }],
    ['entries that are not an array', { name: 'a', entries: {} }],
    ['an entry without a translation', { name: 'a', entries: [{ term: 'x', translations: {} }] }],
    ['duplicate terms', { name: 'a', entries: [{ term: 'İstanbul', translations: { en: 'x' } }, { term: 'istanbul', translations: { en: 'y' } }] }],
    ['a term over 100 characters', { name: 'a', entries: [{ term: 't'.repeat(101), translations: { en: 'x' } }] }],
    ['a note over 200 characters', { name: 'a', entries: [{ term: 't', translations: { en: 'x' }, note: 'n'.repeat(201) }] }],
    ['501 entries', { name: 'a', entries: Array.from({ length: 501 }, (_, i) => ({ term: `t${i}`, translations: { en: 'x' } })) }],
    ['a csv that is not a string', { name: 'a', csv: 5 }],
    ['a csv without a header it knows', { name: 'a', csv: 'foo,bar\n1,2\n' }],
    ['a csv with text after a closing quote', { name: 'a', csv: 'term,en\n"abc"def,x\n' }],
  ])('400 INVALID_MESSAGE for %s, on create and on update', async (_name, payload) => {
    const { app, ana } = await boot();
    const existing = glossaryOf(await create(app, ana, { name: 'keep', entries: ENTRIES }));
    const created = await create(app, ana, payload);
    expect(created.status).toBe(400);
    expect(code(created)).toBe('INVALID_MESSAGE');
    const updated = await put(app, existing.id, ana, payload);
    expect(updated.status).toBe(400);
    expect(glossaryOf(await get(app, existing.id, ana))).toEqual(existing); // unchanged
  });

  it('error messages never echo what was sent', async () => {
    const { app, ana } = await boot();
    const r = await create(app, ana, { name: 'a', entries: [{ term: 'secret-term', translations: {} }, { term: 'SECRET-TERM', translations: { en: 'x' }, note: 'secret-note' }] });
    expect(r.status).toBe(400);
    expect(r.text).not.toMatch(/secret/i);
  });

  it('import from CSV: the same entries as the JSON form', async () => {
    const { app, ana } = await boot();
    const csv = 'term,en,doNotTranslate,note\r\nAr-Ge,R&D,,\r\nMinuvo,,true,"a ""quoted"", comma"\r\n';
    const r = await create(app, ana, { name: 'csv', csv });
    expect(r.status).toBe(201);
    expect(glossaryOf(r).entries).toEqual([
      { term: 'Ar-Ge', translations: { en: 'R&D' } },
      { term: 'Minuvo', translations: {}, doNotTranslate: true, note: 'a "quoted", comma' },
    ]);
  });

  it('CSV export round trip: download, upload again, get the same entries (quotes, commas, formulas)', async () => {
    const { app, ana } = await boot();
    const entries = [
      { term: 'He said "hi", twice', translations: { en: 'x, "y"' }, note: 'line one' },
      { term: '=SUM(A1)', translations: { en: '+1' } },
      { term: 'Minuvo', doNotTranslate: true },
    ];
    const g = glossaryOf(await create(app, ana, { name: 'rt', entries }));
    const csv = await get(app, g.id, ana, '?format=csv');
    expect(csv.status).toBe(200);
    expect(String(csv.headers['content-type'])).toContain('text/csv');
    expect(String(csv.headers['content-disposition'])).toMatch(/^attachment; filename="glossary-[0-9a-f]{8}\.csv"$/);
    expect(csv.text).toContain("'=SUM(A1)");
    expect(csv.text.charCodeAt(0)).toBe(0xfeff);
    const again = glossaryOf(await create(app, ana, { name: 'rt2', csv: csv.text }));
    expect(again.entries).toEqual(g.entries);
  });

  it('format must be json or csv', async () => {
    const { app, ana } = await boot();
    const g = glossaryOf(await create(app, ana, { name: 'a', entries: ENTRIES }));
    expect((await get(app, g.id, ana, '?format=xml')).status).toBe(400);
    expect((await get(app, g.id, ana, '?format=json')).status).toBe(200);
  });

  it('mutating routes: 415 wrong content type, 413 over 256 KB, 403 foreign Origin', async () => {
    const { app, ana } = await boot();
    const g = glossaryOf(await create(app, ana, { name: 'a', entries: ENTRIES }));
    const text = { cookie: ana.cookie, 'Content-Type': 'text/plain' };
    expect((await create(app, ana, '{}', text)).status).toBe(415);
    expect((await put(app, g.id, ana, '{}', text)).status).toBe(415);
    const huge = JSON.stringify({ name: 'a', csv: 'term,en\n' + 'x,'.repeat(140_000) });
    expect((await create(app, ana, huge)).status).toBe(413);
    expect((await put(app, g.id, ana, huge)).status).toBe(413);
    const evil = JSON_H(ana, { Origin: 'https://evil.example' });
    expect((await create(app, ana, { name: 'a', entries: ENTRIES }, evil)).status).toBe(403);
    expect((await put(app, g.id, ana, { name: 'a', entries: ENTRIES }, evil)).status).toBe(403);
    expect((await del(app, g.id, ana, { Origin: 'https://evil.example' })).status).toBe(403);
    expect((await get(app, g.id, ana)).status).toBe(200); // still there
  });

  it('the Origin check comes before any lookup: a foreign Origin gets 403 for unknown glossaries too, never a 404', async () => {
    const { app, ana } = await boot();
    const unknown = '99999999-9999-4999-8999-999999999999';
    const evil = JSON_H(ana, { Origin: 'https://evil.example' });
    expect((await put(app, unknown, ana, { name: 'a', entries: ENTRIES }, evil)).status).toBe(403);
    expect((await del(app, unknown, ana, { Origin: 'https://evil.example' })).status).toBe(403);
  });

  it('a user can have 20 glossaries; the 21st is 409 INVALID_STATE, another user is not affected, deleting makes room', async () => {
    const { app, ana, ben } = await boot();
    const ids: string[] = [];
    for (let i = 0; i < 20; i++) {
      const r = await create(app, ana, { name: `g${i}`, entries: ENTRIES });
      expect(r.status).toBe(201);
      ids.push(glossaryOf(r).id);
    }
    const over = await create(app, ana, { name: 'one too many', entries: ENTRIES });
    expect(over.status).toBe(409);
    expect(code(over)).toBe('INVALID_STATE');
    expect((await create(app, ben, { name: 'mine', entries: ENTRIES })).status).toBe(201);
    expect((await del(app, ids[0]!, ana)).status).toBe(204);
    expect((await create(app, ana, { name: 'again', entries: ENTRIES })).status).toBe(201);
  });
});

describe('glossary and the meeting start', () => {
  const start = async (app: RunningApp, account: Account, glossaryId: unknown, version: 2 | 3 = 3) => {
    const c = await TestClient.connect(app.url, { headers: { cookie: account.cookie } });
    clients.push(c);
    c.send(startMessage({ config: { sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], glossaryId } }, version));
    return c;
  };

  it('a known glossaryId starts the meeting and shows up in the config', async () => {
    const { app, ana } = await boot();
    const g = glossaryOf(await create(app, ana, { name: 'a', entries: ENTRIES }));
    const c = await start(app, ana, g.id);
    const started = await c.waitFor('session.started');
    expect(started.config.glossaryId).toBe(g.id);
  });

  it('an unknown id or another user\'s glossary is the same fatal NOT_FOUND; no session is created', async () => {
    const { app, ana, ben } = await boot();
    const g = glossaryOf(await create(app, ana, { name: 'a', entries: ENTRIES }));
    const foreign = await start(app, ben, g.id);
    const unknown = await start(app, ben, '00000000-0000-4000-8000-000000000000');
    const e1 = await foreign.waitFor('error');
    const e2 = await unknown.waitFor('error');
    expect(e1).toMatchObject({ error: { code: 'NOT_FOUND' }, fatal: true });
    expect(e2.error).toEqual(e1.error);
    expect(foreign.messages.some((m) => m.type === 'session.started')).toBe(false);
  });

  it('a glossaryId that is not a string is a non-fatal INVALID_MESSAGE; v2 ignores the field', async () => {
    const { app, ana } = await boot();
    const bad = await start(app, ana, 5);
    expect(await bad.waitFor('error')).toMatchObject({ error: { code: 'INVALID_MESSAGE' } });
    const v2 = await start(app, ana, '00000000-0000-4000-8000-000000000000', 2);
    const started = await v2.waitFor('session.started');
    expect('glossaryId' in started.config).toBe(false);
  });
});

describe('glossary and the account', () => {
  it('the account export lists glossaries only when there are some; deleting the account removes them', async () => {
    const { app, ana, ben } = await boot();
    const g = glossaryOf(await create(app, ana, { name: 'mine', entries: ENTRIES }));
    await create(app, ben, { name: 'his', entries: ENTRIES });
    const exported = await send(app, 'GET', '/api/account/export', { headers: { cookie: ana.cookie } });
    const file = exported.json as AccountExportFile;
    expect(file.glossaries).toHaveLength(1);
    expect((file.glossaries as Glossary[])[0]).toMatchObject({ id: g.id, name: 'mine' });
    const none = await send(app, 'GET', '/api/account/export', { headers: { cookie: (await signup(app.url, 'Cem', 'cem@example.com')).cookie } });
    expect('glossaries' in (none.json as object)).toBe(false);

    const gone = await fetch(`${app.url}/api/account`, { method: 'DELETE', headers: JSON_H(ana), body: body({ password: 'password-123' }) });
    expect(gone.status).toBe(204);
    // Ben still has his own glossary; Ana's is gone (the owner row is gone too, so only the repository can tell).
    expect(app.context.glossaries.get(g.id)).toBeNull();
    const bens = (await send(app, 'GET', '/api/glossaries', { headers: { cookie: ben.cookie } })).json as GlossariesResponse;
    expect(bens.glossaries).toHaveLength(1);
    expect((await get(app, g.id, ben)).status).toBe(404);
  });
});
