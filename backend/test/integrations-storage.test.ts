import { DatabaseSync } from 'node:sqlite';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { migrate, openDatabase } from '../src/db/database';
import { decryptTokens, encryptTokens } from '../src/integrations/crypto';
import { ExportJobStore, IntegrationStore, RESTART_MESSAGE } from '../src/integrations/stores';
import { makeTmpDir } from './helpers/tmp';

const key = randomBytes(32);
const tokens = { accessToken: 'secret-access-token-123', refreshToken: 'secret-refresh-token-456', expiresAt: 1234 };

function dbWithUser(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  migrate(db);
  for (const id of ['u1', 'u2']) db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, id, `${id}@x.io`, 'h', 1);
  return db;
}

describe('token crypto (§18.3)', () => {
  it('round-trips and the stored form has the v1.iv.tag.ct layout without the plaintext', () => {
    const stored = encryptTokens(key, 'u1', 'notion', tokens);
    expect(stored.split('.')).toHaveLength(4);
    expect(stored.startsWith('v1.')).toBe(true);
    expect(stored).not.toContain(tokens.accessToken);
    expect(Buffer.from(stored.split('.')[3]!, 'base64url').toString('utf8')).not.toContain('secret-access');
    expect(decryptTokens(key, 'u1', 'notion', stored)).toEqual(tokens);
  });

  it('uses a fresh IV per write', () => {
    expect(encryptTokens(key, 'u1', 'notion', tokens)).not.toBe(encryptTokens(key, 'u1', 'notion', tokens));
  });

  it('fails with another user, provider or key (AAD / key)', () => {
    const stored = encryptTokens(key, 'u1', 'notion', tokens);
    expect(decryptTokens(key, 'u2', 'notion', stored)).toBeNull();
    expect(decryptTokens(key, 'u1', 'google-docs', stored)).toBeNull();
    expect(decryptTokens(randomBytes(32), 'u1', 'notion', stored)).toBeNull();
  });

  it('fails on tampering and malformed input', () => {
    const [v, iv, tag, ct] = encryptTokens(key, 'u1', 'notion', tokens).split('.') as [string, string, string, string];
    const flip = (b64: string): string => {
      const b = Buffer.from(b64, 'base64url');
      b[0] = b[0]! ^ 1;
      return b.toString('base64url');
    };
    expect(decryptTokens(key, 'u1', 'notion', [v, iv, tag, flip(ct)].join('.'))).toBeNull();
    expect(decryptTokens(key, 'u1', 'notion', [v, iv, flip(tag), ct].join('.'))).toBeNull();
    expect(decryptTokens(key, 'u1', 'notion', [v, flip(iv), tag, ct].join('.'))).toBeNull();
    expect(decryptTokens(key, 'u1', 'notion', ['v2', iv, tag, ct].join('.'))).toBeNull();
    expect(decryptTokens(key, 'u1', 'notion', 'garbage')).toBeNull();
    expect(decryptTokens(key, 'u1', 'notion', '')).toBeNull();
  });
});

describe('IntegrationStore', () => {
  it('stores only ciphertext, upserts per (user, provider) and cascades on user delete', () => {
    const db = dbWithUser();
    const store = new IntegrationStore(db);
    const ct = encryptTokens(key, 'u1', 'notion', tokens);
    store.upsert({ userId: 'u1', provider: 'notion', tokenCiphertext: ct, scopes: ['a', 'b'], accountLabel: 'WS', now: 10 });
    const raw = JSON.stringify(db.prepare('SELECT * FROM integrations').all());
    expect(raw).not.toContain(tokens.accessToken);
    expect(raw).not.toContain(tokens.refreshToken);

    store.setStatus('u1', 'notion', 'needs_reauth', 20);
    expect(store.find('u1', 'notion')?.status).toBe('needs_reauth');
    store.upsert({ userId: 'u1', provider: 'notion', tokenCiphertext: ct, scopes: ['a'], accountLabel: null, now: 30 });
    const row = store.find('u1', 'notion')!;
    expect(row.status).toBe('connected');
    expect(row.createdAt).toBe(10);
    expect(row.scopes).toEqual(['a']);
    expect(store.list('u1')).toHaveLength(1);
    expect(store.list('u2')).toHaveLength(0);

    db.prepare('DELETE FROM users WHERE id = ?').run('u1');
    expect(store.find('u1', 'notion')).toBeNull();
    db.close();
  });

  it('delete is idempotent', () => {
    const db = dbWithUser();
    const store = new IntegrationStore(db);
    store.delete('u1', 'notion');
    store.delete('u1', 'notion');
    db.close();
  });
});

describe('ExportJobStore', () => {
  it('create → done / failed, counts pending', () => {
    const db = dbWithUser();
    const jobs = new ExportJobStore(db);
    const a = jobs.create({ userId: 'u1', sessionId: 's', destination: 'notion', now: 1 });
    const b = jobs.create({ userId: 'u1', sessionId: 's', destination: 'google-docs', now: 1 });
    expect(jobs.countPending('u1')).toBe(2);
    jobs.markDone(a.id, 'https://x/y', 2);
    jobs.markFailed(b.id, { code: 'EXPORT_FAILED', message: 'nope', retryable: false }, 3);
    expect(jobs.countPending('u1')).toBe(0);
    expect(jobs.find(a.id)).toMatchObject({ status: 'done', url: 'https://x/y' });
    expect(jobs.find(b.id)).toMatchObject({ status: 'failed', errorCode: 'EXPORT_FAILED', retryable: false });
    db.close();
  });

  it('a restart turns pending jobs into failed + retryable', () => {
    const path = join(makeTmpDir('p01-jobs-'), 'm.db');
    const first = openDatabase(path);
    first.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run('u1', 'a', 'a@x.io', 'h', 1);
    const id = new ExportJobStore(first).create({ userId: 'u1', sessionId: 's', destination: 'notion', now: 1 }).id;
    const done = new ExportJobStore(first).create({ userId: 'u1', sessionId: 's', destination: 'notion', now: 1 }).id;
    new ExportJobStore(first).markDone(done, 'u', 2);
    first.close();
    const second = openDatabase(path);
    const store = new ExportJobStore(second);
    expect(store.failPending(99)).toBe(1);
    expect(store.find(id)).toMatchObject({ status: 'failed', errorCode: 'EXPORT_FAILED', errorMessage: RESTART_MESSAGE, retryable: true, updatedAt: 99 });
    expect(store.find(done)?.status).toBe('done');
    expect(store.failPending(100)).toBe(0);
    second.close();
  });
});
