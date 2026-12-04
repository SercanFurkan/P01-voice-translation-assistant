import { cpSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import type { ApiErrorResponse, NotesRequestAccepted, NotesResponse, SpeechServices } from '@p01/shared';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { FakeNotesGenerator, FakeNotesTranslator, createFakeServices, fakeNotes } from './helpers/fake-services';
import { CapturingSink, FakeStt, deferred, err, tick } from './helpers/fakes';

const LEGACY_DIR = fileURLToPath(new URL('./fixtures/legacy-v1/', import.meta.url));

interface Ctx {
  app: RunningApp;
  stt: FakeStt;
  notes: FakeNotesGenerator;
  translator: FakeNotesTranslator;
}
const apps: RunningApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.close();
});

async function boot(env: Record<string, string> = {}, tweak: (c: { notes: FakeNotesGenerator; translator: FakeNotesTranslator }) => void = () => {}): Promise<Ctx> {
  const stt = new FakeStt();
  const notes = new FakeNotesGenerator();
  const translator = new FakeNotesTranslator();
  tweak({ notes, translator });
  const services: SpeechServices = createFakeServices({ stt, notes, notesTranslator: translator });
  const app = await startTestApp({ LIVE_NOTES: 'false', ...env }, services);
  apps.push(app);
  return { app, stt, notes, translator };
}

/** Starts a meeting with one transcribed segment; returns the session and its id. */
async function meeting(ctx: Ctx, notesLanguages: Array<'tr' | 'en'> = ['tr', 'en']) {
  const sink = new CapturingSink();
  const session = await ctx.app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages }, sink);
  ctx.stt.current.final('Merhaba dünya.', 'tr', 0, 1000);
  await tick();
  return { session, sink, id: session.id };
}

const url = (ctx: Ctx, path: string): string => `${ctx.app.url}/api/sessions/${path}`;
const get = (ctx: Ctx, path: string) => fetch(url(ctx, path));
const post = (ctx: Ctx, path: string) => fetch(url(ctx, path), { method: 'POST' });

describe('GET /notes (JSON)', () => {
  it('during the meeting: 200 with not_started variants, no final notes, no draft', async () => {
    const ctx = await boot();
    const { id } = await meeting(ctx);
    const res = await get(ctx, `${id}/notes`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      notes: {
        variants: [
          { language: 'tr', origin: 'generated', status: 'not_started', error: null },
          { language: 'en', origin: 'translated', status: 'not_started', error: null },
        ],
      },
      finalNotes: [],
      liveNotes: null,
    });
  });

  it('after the meeting: ready variants in variants order, plus the draft when there is one', async () => {
    const ctx = await boot();
    const { session, id } = await meeting(ctx);
    session.notes.acceptLive(fakeNotes({ sessionId: id, language: 'tr', kind: 'live', title: 'Live' }));
    await session.end('user');
    await session.settled();
    const body = (await (await get(ctx, `${id}/notes`)).json()) as NotesResponse;
    expect(body.notes.variants.map((v) => v.status)).toEqual(['ready', 'ready']);
    expect(body.finalNotes.map((n) => [n.language, n.kind, n.origin])).toEqual([
      ['tr', 'final', 'generated'],
      ['en', 'final', 'translated'],
    ]);
    expect(body.liveNotes).toMatchObject({ kind: 'live', title: 'Live' });
  });

  it('unknown or malformed ids -> 404 NOT_FOUND; unknown format -> 400 INVALID_MESSAGE', async () => {
    const ctx = await boot();
    const { id } = await meeting(ctx);
    for (const bad of ['11111111-1111-4111-8111-111111111111', '..', 'x']) {
      const res = await get(ctx, `${bad}/notes`);
      expect(res.status).toBe(404);
      expect(((await res.json()) as ApiErrorResponse).error.code).toBe('NOT_FOUND');
    }
    const res = await get(ctx, `${id}/notes?format=pdf`);
    expect(res.status).toBe(400);
    expect(((await res.json()) as ApiErrorResponse).error.code).toBe('INVALID_MESSAGE');
  });

  it('the v1 /summary routes are gone (404)', async () => {
    const ctx = await boot();
    const { id } = await meeting(ctx);
    expect((await get(ctx, `${id}/summary`)).status).toBe(404);
    expect((await post(ctx, `${id}/summary`)).status).toBe(404);
  });
});

describe('GET /notes?format=md', () => {
  async function ended(ctx: Ctx) {
    const m = await meeting(ctx);
    await m.session.end('user');
    await m.session.settled();
    return m.id;
  }

  it('all (default): every ready variant, attachment filename notes-<stamp>-<id8>.md', async () => {
    const ctx = await boot();
    const id = await ended(ctx);
    const res = await get(ctx, `${id}/notes?format=md`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(res.headers.get('content-disposition')).toMatch(new RegExp(`^attachment; filename="notes-\\d{4}-\\d{2}-\\d{2}-\\d{4}-${id.slice(0, 8)}\\.md"$`));
    const md = await res.text();
    expect(md.match(/^# /gm)).toHaveLength(2);
    expect(md).toContain('_Meeting notes · '); // en labels in the second block
    expect(md).toContain('translated from Türkçe');
    expect(await (await get(ctx, `${id}/notes?format=md&lang=all`)).text()).toBe(md);
  });

  it('lang=<code>: one variant, filename gets -<lang>; unknown code -> 400; code without a variant -> 404', async () => {
    const ctx = await boot();
    const id = await ended(ctx);
    const en = await get(ctx, `${id}/notes?format=md&lang=en`);
    expect(en.status).toBe(200);
    expect(en.headers.get('content-disposition')).toMatch(/-en\.md"$/);
    expect((await en.text()).match(/^# /gm)).toHaveLength(1);
    expect((await get(ctx, `${id}/notes?format=md&lang=xx`)).status).toBe(400);
    expect((await get(ctx, `${id}/notes?format=md&lang=de`)).status).toBe(404);
  });

  it('nothing ready and no draft -> 404 (also while still pending, and during the meeting)', async () => {
    const gate = deferred<ReturnType<typeof fakeNotes>>();
    const ctx = await boot({}, ({ notes }) => {
      notes.impl = () => gate.promise;
    });
    const { session, id } = await meeting(ctx);
    expect((await get(ctx, `${id}/notes?format=md`)).status).toBe(404); // running
    await session.end('user');
    await tick();
    expect((await get(ctx, `${id}/notes?format=md`)).status).toBe(404); // pending
    gate.resolve(fakeNotes({ sessionId: id, language: 'tr' }));
    await session.settled();
    expect((await get(ctx, `${id}/notes?format=md`)).status).toBe(200);
  });

  it('final notes failed but a draft exists -> the labelled draft; only for the draft language', async () => {
    const ctx = await boot({}, ({ notes }) => {
      notes.impl = async () => {
        throw err('NOTES_TIMEOUT', true);
      };
    });
    const { session, id } = await meeting(ctx);
    session.notes.acceptLive(fakeNotes({ sessionId: id, language: 'tr', kind: 'live', title: 'Taslak başlık' }));
    await session.end('user');
    await session.settled();
    const res = await get(ctx, `${id}/notes?format=md`);
    expect(res.status).toBe(200);
    const md = await res.text();
    expect(md).toContain('# Taslak başlık');
    expect(md).toContain('Taslak (canlı notlar), son notlar hazır değil');
    expect((await get(ctx, `${id}/notes?format=md&lang=tr`)).status).toBe(200);
    expect((await get(ctx, `${id}/notes?format=md&lang=en`)).status).toBe(404);
  });

  it('transcript downloads include the notes sections', async () => {
    const ctx = await boot();
    const id = await ended(ctx);
    const md = await (await get(ctx, `${id}/transcript?format=md`)).text();
    expect(md).toContain('## Toplantı notları — Fake (Türkçe)');
    expect(md).toContain('## Meeting notes —');
    expect(await (await get(ctx, `${id}/transcript?format=txt`)).text()).toContain('NOTES (Türkçe): Fake');
  });
});

describe('POST /notes (regenerate)', () => {
  it('404 unknown, 409 INVALID_STATE while the meeting runs', async () => {
    const ctx = await boot();
    const { id } = await meeting(ctx);
    expect((await post(ctx, `11111111-1111-4111-8111-111111111111/notes`)).status).toBe(404);
    const res = await post(ctx, `${id}/notes`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as ApiErrorResponse).error.code).toBe('INVALID_STATE');
  });

  it('202 with NotesInfo; pending variants; already pending -> 202 and no new call; re-translates the others', async () => {
    const gate = deferred<ReturnType<typeof fakeNotes>>();
    const ctx = await boot();
    const { session, id } = await meeting(ctx);
    await session.end('user');
    await session.settled();
    expect(ctx.notes.calls).toHaveLength(1);

    ctx.notes.impl = () => gate.promise;
    const res = await post(ctx, `${id}/notes`);
    expect(res.status).toBe(202);
    const body = (await res.json()) as NotesRequestAccepted;
    expect(body.notes.variants.map((v) => v.status)).toEqual(['pending', 'pending']);
    const again = await post(ctx, `${id}/notes`);
    expect(again.status).toBe(202);
    expect(ctx.notes.calls).toHaveLength(2); // one new call, not two
    expect(((await (await get(ctx, `${id}/notes`)).json()) as NotesResponse).finalNotes).toEqual([]);

    gate.resolve(fakeNotes({ sessionId: id, language: 'tr', title: 'Second' }));
    await session.settled();
    expect(ctx.translator.calls).toHaveLength(2); // the English variant was translated again
    const final = (await (await get(ctx, `${id}/notes`)).json()) as NotesResponse;
    expect(final.finalNotes.map((n) => n.language)).toEqual(['tr', 'en']);
    expect(final.finalNotes[0]!.title).toBe('Second');
  });

  it('retry after a failure', async () => {
    let fail = true;
    const ctx = await boot({}, ({ notes }) => {
      const ok = notes.impl;
      notes.impl = (req, o) => (fail ? Promise.reject(err('NOTES_FAILED', true)) : ok(req, o));
    });
    const { session, id } = await meeting(ctx);
    await session.end('user');
    await session.settled();
    const failed = (await (await get(ctx, `${id}/notes`)).json()) as NotesResponse;
    expect(failed.notes.variants[0]).toMatchObject({ status: 'failed', error: { code: 'NOTES_FAILED', retryable: true } });
    fail = false;
    expect((await post(ctx, `${id}/notes`)).status).toBe(202);
    await session.settled();
    expect(((await (await get(ctx, `${id}/notes`)).json()) as NotesResponse).notes.variants.map((v) => v.status)).toEqual(['ready', 'ready']);
  });

  it('409 INVALID_STATE while the server is shutting down', async () => {
    const ctx = await boot();
    const { session, id } = await meeting(ctx);
    await session.end('user');
    await session.settled();
    void ctx.app.context.sessions.shutdown();
    const res = await post(ctx, `${id}/notes`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as ApiErrorResponse).error).toMatchObject({ code: 'INVALID_STATE', retryable: true });
  });
});

describe('POST /notes/:lang', () => {
  it('200 when the variant is already ready (no call), 400 for languages that are not source/target, 404 unknown session', async () => {
    const ctx = await boot();
    const { session, id } = await meeting(ctx);
    await session.end('user');
    await session.settled();
    const calls = ctx.translator.calls.length;
    const ok = await post(ctx, `${id}/notes/en`);
    expect(ok.status).toBe(200);
    expect(((await ok.json()) as NotesRequestAccepted).notes.variants.map((v) => v.status)).toEqual(['ready', 'ready']);
    expect((await post(ctx, `${id}/notes/tr`)).status).toBe(200);
    expect(ctx.translator.calls).toHaveLength(calls);
    for (const bad of ['de', 'zz', 'EN']) {
      const res = await post(ctx, `${id}/notes/${bad}`);
      expect(res.status).toBe(400);
      expect(((await res.json()) as ApiErrorResponse).error.code).toBe('UNSUPPORTED_LANGUAGE');
    }
    expect((await post(ctx, `11111111-1111-4111-8111-111111111111/notes/en`)).status).toBe(404);
  });

  it('202 and the language is appended when it is new; the result is pushed and downloadable', async () => {
    const ctx = await boot();
    const { session, sink, id } = await meeting(ctx, ['tr']);
    await session.end('user');
    await session.settled();
    const res = await post(ctx, `${id}/notes/en`);
    expect(res.status).toBe(202);
    expect(((await res.json()) as NotesRequestAccepted).notes.variants.map((v) => [v.language, v.status])).toEqual([
      ['tr', 'ready'],
      ['en', 'pending'],
    ]);
    await session.settled();
    expect(sink.ofType('notes.ready').map((m) => m.notes.language)).toEqual(['tr', 'en']);
    expect((await get(ctx, `${id}/notes?format=md&lang=en`)).status).toBe(200);
    const info = (await (await get(ctx, id)).json()) as { config: { notesLanguages: string[] }; notes: { variants: unknown[] } };
    expect(info.config.notesLanguages).toEqual(['tr', 'en']);
    expect(info.notes.variants).toHaveLength(2);
  });

  it('409 INVALID_STATE while the meeting runs and when the primary failed', async () => {
    const ctx = await boot({}, ({ notes }) => {
      notes.impl = async () => {
        throw err('NOTES_REFUSED', false);
      };
    });
    const { session, id } = await meeting(ctx);
    expect((await post(ctx, `${id}/notes/en`)).status).toBe(409);
    await session.end('user');
    await session.settled();
    const res = await post(ctx, `${id}/notes/en`);
    expect(res.status).toBe(409);
    expect(((await res.json()) as ApiErrorResponse).error.code).toBe('INVALID_STATE');
  });

  it('a failed translation is retried by POST', async () => {
    let fail = true;
    const ctx = await boot({}, ({ translator }) => {
      const ok = translator.impl;
      translator.impl = (req, o) => (fail ? Promise.reject(err('NOTES_TRANSLATION_FAILED', true)) : ok(req, o));
    });
    const { session, id } = await meeting(ctx);
    await session.end('user');
    await session.settled();
    expect(((await (await get(ctx, `${id}/notes`)).json()) as NotesResponse).notes.variants[1]).toMatchObject({ status: 'failed' });
    fail = false;
    expect((await post(ctx, `${id}/notes/en`)).status).toBe(202);
    await session.settled();
    expect(((await (await get(ctx, `${id}/notes`)).json()) as NotesResponse).notes.variants[1]!.status).toBe('ready');
  });
});

describe('legacy v1 sessions over REST', () => {
  async function bootLegacy(n: number) {
    // Folder storage: these tests seed v1 folders after start and read them back (db import: storage-importer.test.ts).
    const ctx = await boot({ STORAGE_BACKEND: 'files' });
    const id = `aaaaaaaa-0000-4000-8000-00000000000${n}`;
    const dir = join(ctx.app.config.dataDir, 'sessions', id);
    mkdirSync(join(ctx.app.config.dataDir, 'sessions'), { recursive: true });
    cpSync(join(LEGACY_DIR, id), dir, { recursive: true });
    return { ctx, id, dir };
  }

  it('GET /notes, md and transcript are served from the converted summary without touching the files', async () => {
    const { ctx, id, dir } = await bootLegacy(1);
    const before = readFileSync(join(dir, 'session.json'), 'utf8');
    const body = (await (await get(ctx, `${id}/notes`)).json()) as NotesResponse;
    expect(body.notes.variants).toEqual([{ language: 'en', origin: 'generated', status: 'ready', error: null }]);
    expect(body.finalNotes[0]).toMatchObject({ title: 'Release planning', kind: 'final', openQuestions: [] });
    const md = await (await get(ctx, `${id}/notes?format=md`)).text();
    expect(md).toContain('# Release planning');
    expect(md).toContain('- Tests are complete');
    expect(await (await get(ctx, `${id}/transcript?format=md`)).text()).toContain('## Meeting notes — Release planning (English)');
    expect(((await (await get(ctx, id)).json()) as { notes: unknown }).notes).toEqual(body.notes);
    expect(readFileSync(join(dir, 'session.json'), 'utf8')).toBe(before);
    expect(existsSync(join(dir, 'notes.json'))).toBe(false);
  });

  it('the first POST rewrites the folder as v2 and keeps summary.json', async () => {
    const { ctx, id, dir } = await bootLegacy(1);
    const summary = readFileSync(join(dir, 'summary.json'), 'utf8');
    const res = await post(ctx, `${id}/notes/tr`);
    expect(res.status).toBe(202);
    await ctx.app.context.sessions.get(id)!.settled();
    expect(JSON.parse(readFileSync(join(dir, 'session.json'), 'utf8')).version).toBe(2);
    expect(existsSync(join(dir, 'notes.json'))).toBe(true);
    expect(readFileSync(join(dir, 'summary.json'), 'utf8')).toBe(summary);
    const body = (await (await get(ctx, `${id}/notes`)).json()) as NotesResponse;
    expect(body.notes.variants.map((v) => [v.language, v.status])).toEqual([
      ['en', 'ready'],
      ['tr', 'ready'],
    ]);
  });

  it('a legacy failed summary can be regenerated (POST /notes) using the stored transcript', async () => {
    const { ctx, id } = await bootLegacy(2);
    const before = (await (await get(ctx, `${id}/notes`)).json()) as NotesResponse;
    expect(before.notes.variants[0]).toMatchObject({ status: 'failed', error: { code: 'NOTES_TIMEOUT' } });
    expect((await post(ctx, `${id}/notes`)).status).toBe(202);
    await ctx.app.context.sessions.get(id)!.settled();
    expect(ctx.notes.calls).toHaveLength(1);
    expect(ctx.notes.calls[0]!.segments).toHaveLength(2);
    expect(ctx.notes.calls[0]!.language).toBe('en');
    expect(((await (await get(ctx, `${id}/notes`)).json()) as NotesResponse).notes.variants[0]!.status).toBe('ready');
  });
});
