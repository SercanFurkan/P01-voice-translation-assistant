import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { SessionId } from '@p01/shared';
import { openDatabase, type Database } from '../src/db/database';
import { ExportCache } from '../src/export/cache';
import { ExportJobStore } from '../src/integrations/stores';
import { silentLogger, createLogger } from '../src/log';
import { MeetingDeletion, type MeetingDeletionDeps } from '../src/meetings/deletion';
import { ShareService } from '../src/share/service';
import { EmailLog } from '../src/share/email/limits';
import { FakeMeetingRepository } from './helpers/fake-meeting-repository';
import { makeTmpDir } from './helpers/tmp';

const A: SessionId = '11111111-1111-4111-8111-111111111111';
const B: SessionId = '22222222-2222-4222-8222-222222222222';

const dbs: Database[] = [];
afterEach(() => {
  for (const d of dbs.splice(0)) d.close();
});

function setup(over: Partial<MeetingDeletionDeps> = {}, opts: { repository?: boolean; lines?: string[] } = {}) {
  const dataDir = makeTmpDir('p01-del-');
  const db = openDatabase(':memory:');
  dbs.push(db);
  db.prepare("INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('u1', 'U', 'u@example.com', 'x', 1)").run();
  db.prepare("INSERT INTO share_destinations (id, user_id, kind, name, ciphertext, masked_url, events, lang, auto_send, created_at) VALUES ('d1', 'u1', 'webhook', 'n', 'c', 'm', 'e', NULL, 0, 1)").run();
  for (const sid of [A, B]) {
    mkdirSync(join(dataDir, 'sessions', sid), { recursive: true });
    writeFileSync(join(dataDir, 'sessions', sid, 'session.json'), '{}');
    writeFileSync(join(dataDir, 'sessions', sid, 'segments.jsonl'), '');
    db.prepare("INSERT INTO export_jobs (id, user_id, session_id, destination, status, created_at, updated_at) VALUES (?, 'u1', ?, 'notion', 'done', 1, 1)").run(`job-${sid}`, sid);
    db.prepare("INSERT INTO email_sends (id, user_id, session_id, recipient_hashes, recipient_count, status, created_at, updated_at) VALUES (?, 'u1', ?, '[]', 1, 'sent', 1, 1)").run(`mail-${sid}`, sid);
    db.prepare("INSERT INTO share_deliveries (id, destination_id, session_id, notes_generated_at, trigger, status, attempts, created_at, updated_at) VALUES (?, 'd1', ?, 'g', 'manual', 'done', 1, 1, 1)").run(`del-${sid}`, sid);
  }
  const repository = new FakeMeetingRepository().add({ sessionId: A, startedAtMs: 1 }).add({ sessionId: B, startedAtMs: 2 });
  const forgets: string[] = [];
  const unforgets: string[] = [];
  const cache = new ExportCache();
  const cacheParts = (sessionId: string) => ({ sessionId, format: 'pdf', lang: 'tr', include: ['notes'], preset: null, notesVersion: 'v', speakersVersion: 0 });
  for (const sid of [A, B]) cache.set(`k-${sid}`, cacheParts(sid), Buffer.alloc(4));
  const sessions = {
    result: 'ok' as 'ok' | 'live',
    async forget(id: SessionId) {
      forgets.push(id);
      return this.result;
    },
    unforget(id: SessionId) {
      unforgets.push(id);
    },
  };
  const lines = opts.lines ?? [];
  const deps: MeetingDeletionDeps = {
    dataDir,
    sessions,
    repository: opts.repository === false ? null : repository,
    jobStore: new ExportJobStore(db),
    emailLog: new EmailLog(db, (a) => a, () => 0, { perHour: 10, perDay: 10 }),
    share: { deleteDeliveriesForSession: (id) => ShareService.prototype.deleteDeliveriesForSession.call({ options: { db } }, id) },
    exportCache: cache,
    log: createLogger({ level: 'debug', sink: (l) => lines.push(l) }),
    ...over,
  };
  const count = (table: string, sid: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ?`).get(sid)?.n);
  return { deps, del: new MeetingDeletion(deps), dataDir, db, repository, sessions, forgets, unforgets, cache, count, lines };
}

describe('MeetingDeletion.deleteSession (ARCHITECTURE §20.11)', () => {
  it('a live meeting answers live and nothing is deleted', async () => {
    const s = setup();
    s.sessions.result = 'live';
    expect(await s.del.deleteSession(A, 'user')).toBe('live');
    expect(existsSync(join(s.dataDir, 'sessions', A))).toBe(true);
    expect(s.repository.has(A)).toBe(true);
    expect(s.count('export_jobs', A)).toBe(1);
    expect(s.unforgets).toEqual([]);
  });

  it('removes folder, rows, related rows and cache entries of that session only', async () => {
    const s = setup();
    expect(await s.del.deleteSession(A, 'user')).toBe('deleted');
    expect(existsSync(join(s.dataDir, 'sessions', A))).toBe(false);
    expect(s.repository.has(A)).toBe(false);
    for (const t of ['export_jobs', 'email_sends', 'share_deliveries']) {
      expect(s.count(t, A)).toBe(0);
      expect(s.count(t, B)).toBe(1);
    }
    expect(s.cache.get(`k-${A}`)).toBeNull();
    expect(s.cache.get(`k-${B}`)).not.toBeNull();
    expect(existsSync(join(s.dataDir, 'sessions', B))).toBe(true);
    expect(s.repository.has(B)).toBe(true);
    expect(s.forgets).toEqual([A]);
    expect(s.unforgets).toEqual([A]);
  });

  it('deletes the temp audio of that session only (speaker pass leftovers, §17.13)', async () => {
    const s = setup();
    const dir = join(s.dataDir, 'tmp-audio');
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${A}.pcm`), 'x');
    writeFileSync(join(dir, `${B}.pcm`), 'x');
    expect(await s.del.deleteSession(A, 'user')).toBe('deleted');
    expect(existsSync(join(dir, `${A}.pcm`))).toBe(false);
    expect(existsSync(join(dir, `${B}.pcm`))).toBe(true);
  });

  it('works when the folder never existed and when repeated', async () => {
    const s = setup();
    await s.del.deleteSession(A, 'user');
    expect(await s.del.deleteSession(A, 'user')).toBe('deleted');
  });

  it('works without a repository (files mode)', async () => {
    const s = setup({}, { repository: false });
    expect(await s.del.deleteSession(A, 'user')).toBe('deleted');
    expect(existsSync(join(s.dataDir, 'sessions', A))).toBe(false);
    expect(s.count('export_jobs', A)).toBe(0);
  });

  it('a folder removal failure throws, leaves rows intact, and a retry works', async () => {
    let fail = true;
    const s = setup({
      removeDir: async () => {
        if (fail) throw Object.assign(new Error('EACCES: /secret/path'), { name: 'EACCES' });
      },
    });
    await expect(s.del.deleteSession(A, 'user')).rejects.toThrow();
    expect(s.repository.has(A)).toBe(true);
    expect(s.repository.calls).not.toContain('deleteSession');
    expect(s.unforgets).toEqual([A]); // the id is not protected after a failure
    fail = false;
    expect(await s.del.deleteSession(A, 'user')).toBe('deleted');
    expect(s.repository.has(A)).toBe(false);
  });

  it('logs id and reason at info, never anything else; a failure logs only the error name', async () => {
    const lines: string[] = [];
    const s = setup({}, { lines });
    await s.del.deleteSession(A, 'retention');
    const entry = JSON.parse(lines.at(-1)!) as Record<string, unknown>;
    expect(entry).toMatchObject({ level: 'info', msg: 'meeting deleted', sessionId: A, reason: 'retention' });

    const lines2: string[] = [];
    const f = setup({ removeDir: async () => { throw new Error('EACCES /home/secret/path'); } }, { lines: lines2 });
    await expect(f.del.deleteSession(A, 'user')).rejects.toThrow();
    expect(lines2.join('\n')).not.toContain('/home/secret');
  });

  it('rejects an invalid id before touching anything', async () => {
    const s = setup();
    await expect(s.del.deleteSession('../..', 'user')).rejects.toThrow();
    expect(s.forgets).toEqual([]);
  });
});

describe('writes that land while the folder is being removed', () => {
  it('a cache entry and rows written during the folder step are cleaned in a second pass', async () => {
    const s = setup({
      removeDir: async () => {
        // an export render / share job that was already running finishes while rm is in flight
        s.cache.set(`late-${A}`, { sessionId: A, format: 'pdf', lang: 'tr', include: ['notes'], preset: null, notesVersion: 'v', speakersVersion: 0 }, Buffer.alloc(4));
        s.db.prepare("INSERT INTO export_jobs (id, user_id, session_id, destination, status, created_at, updated_at) VALUES ('late-job', 'u1', ?, 'notion', 'done', 1, 1)").run(A);
        s.db.prepare("INSERT INTO email_sends (id, user_id, session_id, recipient_hashes, recipient_count, status, created_at, updated_at) VALUES ('late-mail', 'u1', ?, '[]', 1, 'sent', 1, 1)").run(A);
        s.db.prepare("INSERT INTO share_deliveries (id, destination_id, session_id, notes_generated_at, trigger, status, attempts, created_at, updated_at) VALUES ('late-del', 'd1', ?, 'g2', 'manual', 'done', 1, 1, 1)").run(A);
      },
    });
    expect(await s.del.deleteSession(A, 'user')).toBe('deleted');
    expect(s.cache.get(`late-${A}`)).toBeNull();
    for (const t of ['export_jobs', 'email_sends', 'share_deliveries']) expect(s.count(t, A)).toBe(0);
    expect(s.count('export_jobs', B)).toBe(1);
    expect(s.repository.has(A)).toBe(false);
  });
});

describe('a failing step never orphans rows (ARCHITECTURE §20.11)', () => {
  it.each([
    ['export_jobs', (s: ReturnType<typeof setup>) => (s.deps.jobStore.deleteForSession = () => { throw Object.assign(new Error('boom: Gizli metin'), { name: 'SqliteError' }); })],
    ['email_sends', (s: ReturnType<typeof setup>) => (s.deps.emailLog!.deleteForSession = () => { throw Object.assign(new Error('boom: Gizli metin'), { name: 'SqliteError' }); })],
    ['share_deliveries', (s: ReturnType<typeof setup>) => (s.deps.share.deleteDeliveriesForSession = () => { throw Object.assign(new Error('boom: Gizli metin'), { name: 'SqliteError' }); })],
  ])('a %s failure leaves the meeting reachable, is logged by step with the error name only, and a retry finishes', async (step, breakIt) => {
    const lines: string[] = [];
    const s = setup({}, { lines });
    const real = { jobs: s.deps.jobStore.deleteForSession, mail: s.deps.emailLog!.deleteForSession, share: s.deps.share.deleteDeliveriesForSession };
    breakIt(s);
    await expect(s.del.deleteSession(A, 'user')).rejects.toThrow();
    expect(s.repository.has(A)).toBe(true); // the meeting is still there: the retry can find it
    expect(existsSync(join(s.dataDir, 'sessions', A))).toBe(true);
    const entry = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((e) => e.msg === 'meeting deletion step failed');
    expect(entry).toMatchObject({ level: 'error', sessionId: A, step, errName: 'SqliteError' });
    expect(lines.join('\n')).not.toContain('Gizli');
    s.deps.jobStore.deleteForSession = real.jobs;
    s.deps.emailLog!.deleteForSession = real.mail;
    s.deps.share.deleteDeliveriesForSession = real.share;
    expect(await s.del.deleteSession(A, 'user')).toBe('deleted');
    for (const t of ['export_jobs', 'email_sends', 'share_deliveries']) expect(s.count(t, A)).toBe(0);
    expect(s.repository.has(A)).toBe(false);
  });

  it('a meeting-rows failure leaves the meeting (and a retry works)', async () => {
    const s = setup();
    s.repository.failDeleteOnce = true;
    await expect(s.del.deleteSession(A, 'user')).rejects.toThrow();
    expect(s.repository.has(A)).toBe(true);
    expect(await s.del.deleteSession(A, 'user')).toBe('deleted');
  });
});

describe('a job running for a deleted session', () => {
  it('ends failed without crashing (its row is gone, updates hit nothing)', async () => {
    const { ExportJobRunner } = await import('../src/integrations/jobs');
    const { ExportError } = await import('../src/integrations/errors');
    const db = openDatabase(':memory:');
    dbs.push(db);
    db.prepare("INSERT INTO users (id, name, email, password_hash, created_at) VALUES ('u1', 'U', 'u@example.com', 'x', 1)").run();
    const jobStore = new ExportJobStore(db);
    const runner = new ExportJobRunner({
      service: { jobStore } as never,
      log: silentLogger,
      findSession: async () => null,
      notify: () => {},
    });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const job = runner.submitTask({
      userId: 'u1',
      sessionId: A,
      destination: 'email',
      run: async () => {
        await gate;
        throw new ExportError('EXPORT_FAILED', 'The session is no longer available.', false);
      },
    });
    jobStore.deleteForSession(A);
    release();
    await runner.whenIdle();
    expect(jobStore.find(job.jobId)).toBeNull();
  });
});
