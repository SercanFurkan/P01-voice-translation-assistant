import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { AccountExportFile, Bookmark, SessionId } from '@p01/shared';
import { SqliteBookmarkRepository } from '../src/bookmarks/repository';
import { BookmarkService } from '../src/bookmarks/service';
import { openDatabase, type Database } from '../src/db/database';
import { ExportCache } from '../src/export/cache';
import { ExportJobStore } from '../src/integrations/stores';
import { silentLogger } from '../src/log';
import { MeetingDeletion } from '../src/meetings/deletion';
import { ShareService } from '../src/share/service';
import { EmailLog } from '../src/share/email/limits';
import type { RunningApp } from '../src/app';
import { startTestApp } from './helpers/app';
import { signup } from './helpers/auth';
import { createFakeServices } from './helpers/fake-services';
import { FakeMeetingRepository } from './helpers/fake-meeting-repository';
import { CapturingSink, FakeStt } from './helpers/fakes';
import { makeTmpDir } from './helpers/tmp';

const A: SessionId = '11111111-1111-4111-8111-111111111111';
const B: SessionId = '22222222-2222-4222-8222-222222222222';
const bookmark = (sessionId: string, n: number): Bookmark => ({ id: `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`, sessionId, clientId: `c${n}`, atMs: n * 1000, note: `note ${n}`, segmentIds: [], createdAt: '2026-11-20T14:10:00.000Z' });

const dbs: Database[] = [];
const apps: RunningApp[] = [];
afterEach(async () => {
  for (const d of dbs.splice(0)) d.close();
  for (const a of apps.splice(0)) await a.close();
});

function setup(over: { removeDir?: (p: string) => Promise<void> } = {}) {
  const dataDir = makeTmpDir('p01-bmdel-');
  const db = openDatabase(':memory:');
  dbs.push(db);
  const bookmarks = new BookmarkService(new SqliteBookmarkRepository(db));
  for (const sid of [A, B]) mkdirSync(join(dataDir, 'sessions', sid), { recursive: true });
  for (const sid of [A, B]) writeFileSync(join(dataDir, 'sessions', sid, 'session.json'), '{}');
  [bookmark(A, 1), bookmark(A, 2), bookmark(B, 3)].forEach((b) => bookmarks.repository.insert(b));
  const deletion = new MeetingDeletion({
    dataDir,
    sessions: { forget: async () => 'ok', unforget: () => undefined },
    repository: new FakeMeetingRepository().add({ sessionId: A, startedAtMs: 1 }).add({ sessionId: B, startedAtMs: 2 }),
    jobStore: new ExportJobStore(db),
    emailLog: new EmailLog(db, (a) => a, () => 0, { perHour: 10, perDay: 10 }),
    share: { deleteDeliveriesForSession: (id) => ShareService.prototype.deleteDeliveriesForSession.call({ options: { db } }, id) },
    exportCache: new ExportCache(),
    bookmarks,
    log: silentLogger,
    ...over,
  });
  return { bookmarks, deletion };
}

describe('MeetingDeletion removes bookmarks (ARCHITECTURE §20.11, §22.4)', () => {
  it.each(['user', 'account', 'retention'] as const)('reason %s: the meeting\'s bookmarks go, another meeting\'s stay', async (reason) => {
    const s = setup();
    expect(await s.deletion.deleteSession(A, reason)).toBe('deleted');
    expect(s.bookmarks.list(A)).toEqual([]);
    expect(s.bookmarks.list(B)).toHaveLength(1);
  });

  it('a repeated deletion is fine', async () => {
    const s = setup();
    await s.deletion.deleteSession(A, 'user');
    expect(await s.deletion.deleteSession(A, 'user')).toBe('deleted');
  });

  it('a bookmark that lands while the folder is removed is cleaned by the second pass', async () => {
    const holder: { s?: ReturnType<typeof setup> } = {};
    const s = setup({
      removeDir: async () => {
        holder.s!.bookmarks.repository.insert(bookmark(A, 9));
      },
    });
    holder.s = s;
    await s.deletion.deleteSession(A, 'user');
    expect(s.bookmarks.list(A)).toEqual([]);
  });

  it('a failing folder removal keeps the meeting reachable and a retry finishes the job (bookmarks already gone, no error)', async () => {
    let fail = true;
    const s = setup({
      removeDir: async () => {
        if (fail) throw new Error('EACCES');
      },
    });
    await expect(s.deletion.deleteSession(A, 'user')).rejects.toThrow();
    fail = false;
    expect(await s.deletion.deleteSession(A, 'user')).toBe('deleted');
    expect(s.bookmarks.list(A)).toEqual([]);
  });
});

describe('bookmarks in the app: account export, account deletion and retention', () => {
  async function boot() {
    const app = await startTestApp({ MOCK_MODE: 'true', AUTH_REQUIRED: 'true' }, createFakeServices({ stt: new FakeStt() }));
    apps.push(app);
    return app;
  }
  async function meetingOf(app: RunningApp, userId: string) {
    const session = await app.context.sessions.start({ sourceLanguage: 'tr', targetLanguage: 'en', audioSources: ['mic'], notesLanguages: ['tr'] }, new CapturingSink(), userId);
    await session.end('user');
    await session.settled();
    return session;
  }

  it('the account export lists them per meeting, only when there are some', async () => {
    const app = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const withMark = await meetingOf(app, ana.user.id);
    const without = await meetingOf(app, ana.user.id);
    const made = withMark.markBookmark({ clientId: 'a', atMs: 0, note: 'keep this' });
    expect(made.ok).toBe(true);
    const file = (await (await fetch(`${app.url}/api/account/export`, { headers: { cookie: ana.cookie } })).json()) as AccountExportFile;
    const byId = new Map(file.sessions.map((s) => [s.sessionId, s]));
    expect(byId.get(withMark.id)!.bookmarks).toEqual([(made as { bookmark: Bookmark }).bookmark]);
    expect(byId.get(without.id)).not.toHaveProperty('bookmarks');
  });

  it('deleting the account removes the bookmarks of its meetings and nobody else\'s', async () => {
    const app = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const ben = await signup(app.url, 'Ben', 'ben@example.com');
    const anas = await meetingOf(app, ana.user.id);
    const bens = await meetingOf(app, ben.user.id);
    anas.markBookmark({ clientId: 'a', atMs: 0, note: null });
    bens.markBookmark({ clientId: 'b', atMs: 0, note: null });
    expect(app.context.bookmarks.list(anas.id)).toHaveLength(1);
    const gone = await fetch(`${app.url}/api/account`, { method: 'DELETE', headers: { 'Content-Type': 'application/json', cookie: ana.cookie }, body: JSON.stringify({ password: 'password-123' }) });
    expect(gone.status).toBe(204);
    expect(app.context.bookmarks.list(anas.id)).toEqual([]);
    expect(app.context.bookmarks.list(bens.id)).toHaveLength(1);
  });

  it('retention and a user delete both go through MeetingDeletion, so they remove bookmarks too', async () => {
    const app = await boot();
    const ana = await signup(app.url, 'Ana', 'ana@example.com');
    const one = await meetingOf(app, ana.user.id);
    const two = await meetingOf(app, ana.user.id);
    one.markBookmark({ clientId: 'a', atMs: 0, note: null });
    two.markBookmark({ clientId: 'a', atMs: 0, note: null });
    // The retention job holds the app's MeetingDeletion and calls deleteSession(id, 'retention').
    expect(await app.context.meetingDeletion.deleteSession(one.id, 'retention')).toBe('deleted');
    expect(app.context.bookmarks.list(one.id)).toEqual([]);
    const res = await fetch(`${app.url}/api/sessions/${two.id}`, { method: 'DELETE', headers: { cookie: ana.cookie } });
    expect(res.status).toBe(204);
    expect(app.context.bookmarks.list(two.id)).toEqual([]);
  });
});
