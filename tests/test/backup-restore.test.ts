import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { api, boot, runMeeting, signup } from './meeting-harness';

const BACKEND = resolve(__dirname, '..', '..', 'backend');
// tsx's JS entry run by this node: `node_modules/.bin/tsx` is a shell script that Windows cannot spawn directly.
const TSX_CLI = resolve(BACKEND, '..', 'node_modules', 'tsx', 'dist', 'cli.mjs');

function cli(script: string, args: string[], env: Record<string, string>) {
  const r = spawnSync(process.execPath, [TSX_CLI, join(BACKEND, 'src', 'cli', script), ...args], {
    cwd: BACKEND,
    env: { PATH: process.env.PATH ?? '', HOME: process.env.HOME ?? '', ...env },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { code: r.status, out: r.stdout.trim(), err: r.stderr.trim() };
}

describe('backup and restore drill (mock meeting -> db:backup -> db:verify -> new app on the copy)', () => {
  it('the restored app serves the same list, search hit and transcript', async () => {
    const dataDir = (await import('node:fs/promises')).mkdtemp(join((await import('node:os')).tmpdir(), 'p01-drill-'));
    const dir = await dataDir;
    const dbPath = join(dir, 'minuvo.db');
    const backupDir = join(dir, 'backups');
    const { app } = await boot({ dataDir: dir, env: { DATABASE_PATH: dbPath, AUTH_REQUIRED: 'true' } });
    const user = await signup(app, 'Ana', 'ana@example.com');
    const { sessionId, texts } = await runMeeting(app, { cookie: user.cookie, sentences: 2 });

    const list = async (a: typeof app, cookie: string) => await (await api(a, '/api/sessions', { cookie })).json() as { items: Array<{ sessionId: string }> };
    const before = await list(app, user.cookie);
    expect(before.items.map((s) => s.sessionId)).toContain(sessionId);
    const word = texts[0]!.split(/\s+/).find((w) => w.length > 3) ?? texts[0]!;
    const searchBefore = await (await api(app, `/api/sessions/search?q=${encodeURIComponent(word)}`, { cookie: user.cookie })).json() as { items?: unknown[] };
    expect(searchBefore.items?.length ?? 0, 'search must find the meeting before the backup').toBeGreaterThan(0);
    const transcriptBefore = await (await api(app, `/api/sessions/${sessionId}/transcript?format=md`, { cookie: user.cookie })).text();
    expect(transcriptBefore).toContain(texts[0]!);

    // The backup runs in a separate process while the app is still running (WAL).
    const env = { DATABASE_PATH: dbPath, BACKUP_DIR: backupDir, DATA_DIR: dir, NODE_ENV: 'development' };
    const backup = cli('db-backup.ts', [], env);
    expect(backup.err).toBe('');
    expect(backup.code).toBe(0);
    expect(backup.out).toMatch(/^backup ok .*minuvo-\d{8}-\d{6}Z\.db \d+ schema=\d+ \d+ms$/);
    const files = readdirSync(backupDir);
    expect(files).toHaveLength(1);
    const backupFile = join(backupDir, files[0]!);
    expect(statSync(backupFile).size).toBeGreaterThan(0);

    const verify = cli('db-verify.ts', [backupFile], env);
    expect(verify.code, verify.err).toBe(0);
    expect(verify.out).toMatch(/^verify ok schema=\d+/);

    // Restore: a new app on a copy of the backup file.
    const restoredDir = (await import('node:fs/promises')).mkdtemp(join((await import('node:os')).tmpdir(), 'p01-restore-'));
    const rdir = await restoredDir;
    const restoredDb = join(rdir, 'minuvo.db');
    copyFileSync(backupFile, restoredDb);
    const { app: restored } = await boot({ dataDir: rdir, env: { DATABASE_PATH: restoredDb, AUTH_REQUIRED: 'true' } });
    const login = await fetch(`${restored.url}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: user.email, password: user.password }),
    });
    expect(login.status).toBe(200);
    const cookie = (login.headers.get('set-cookie') ?? '').split(';')[0]!;

    expect((await list(restored, cookie)).items.map((s) => s.sessionId)).toEqual(before.items.map((s) => s.sessionId));
    const searchAfter = await (await api(restored, `/api/sessions/search?q=${encodeURIComponent(word)}`, { cookie })).json();
    expect(searchAfter).toEqual(searchBefore);
    const transcriptAfter = await (await api(restored, `/api/sessions/${sessionId}/transcript?format=md`, { cookie })).text();
    expect(transcriptAfter).toBe(transcriptBefore);
  }, 90_000);

  it('db:verify rejects a corrupt file with exit 1 and no stack trace', async () => {
    const dir = await (await import('node:fs/promises')).mkdtemp(join((await import('node:os')).tmpdir(), 'p01-bad-'));
    const bad = join(dir, 'bad.db');
    writeFileSync(bad, Buffer.from('this is not a sqlite database at all'.repeat(200)));
    const r = cli('db-verify.ts', [bad], {});
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^verify failed/);
    expect(r.err).not.toContain('    at ');
  });

  it('db:verify without an argument is a usage error (exit 2) and db:backup refuses a missing database', () => {
    expect(cli('db-verify.ts', [], {}).code).toBe(2);
    const dir = join(resolve(BACKEND, '..'), 'node_modules', '.cache', 'does-not-exist');
    expect(existsSync(join(dir, 'x.db'))).toBe(false);
    const r = cli('db-backup.ts', [], { DATABASE_PATH: join(dir, 'x.db'), BACKUP_DIR: join(dir, 'b'), NODE_ENV: 'development' });
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^backup failed/);
  });
});
