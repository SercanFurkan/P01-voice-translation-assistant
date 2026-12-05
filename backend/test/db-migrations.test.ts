import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate, openDatabase, readMigrations } from '../src/db/database';
import { makeTmpDir } from './helpers/tmp';

function tables(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((r) => String(r.name));
}

describe('migrations', () => {
  it('apply on an empty database and create the auth tables', () => {
    const db = new DatabaseSync(':memory:');
    expect(migrate(db)).toEqual(readMigrations().map((m) => m.version));
    expect(tables(db)).toEqual([
      'auth_sessions', 'bookmarks', 'consent_records', 'email_sends', 'export_jobs', 'extension_tokens', 'extra_translations', 'glossaries', 'integrations', 'legacy_imports',
      'notes', 'schema_migrations', 'search_docs', 'search_fts', 'search_fts_config', 'search_fts_data', 'search_fts_docsize',
      'search_fts_idx', 'segments', 'sessions', 'share_deliveries', 'share_destinations', 'speakers', 'translations', 'usage_global_days', 'usage_sessions', 'usage_user_days', 'users',
    ]);
    db.close();
  });

  it('are idempotent on restart (file database opened twice)', () => {
    const path = join(makeTmpDir('p01-db-'), 'nested', 'minuvo.db');
    const first = openDatabase(path);
    first.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run('u1', 'Ana', 'ana@example.com', 'h', 1);
    first.close();
    const second = openDatabase(path);
    expect(migrate(second)).toEqual([]);
    expect(second.prepare('SELECT COUNT(*) AS n FROM users').get()!.n).toBe(1);
    expect(second.prepare('SELECT version FROM schema_migrations').all().map((r) => Number(r.version))).toEqual(readMigrations().map((m) => m.version));
    second.close();
  });

  it('roll back a failing migration completely', () => {
    const dir = makeTmpDir('p01-mig-');
    writeFileSync(join(dir, '001_ok.sql'), 'CREATE TABLE a (x INTEGER);');
    writeFileSync(join(dir, '002_bad.sql'), 'CREATE TABLE b (x INTEGER); THIS IS NOT SQL;');
    const db = new DatabaseSync(':memory:');
    expect(() => migrate(db, readMigrations(dir))).toThrow();
    expect(tables(db)).toEqual(['a', 'schema_migrations']);
    db.close();
  });

  it('reads files in number order and ignores other files', () => {
    const dir = makeTmpDir('p01-mig-');
    writeFileSync(join(dir, '002_second.sql'), 'SELECT 1;');
    writeFileSync(join(dir, '001_first.sql'), 'SELECT 1;');
    writeFileSync(join(dir, 'README.md'), '#');
    expect(readMigrations(dir).map((m) => m.name)).toEqual(['001_first.sql', '002_second.sql']);
  });

  it('enforce unique emails and cascade deletes', () => {
    const db = openDatabase(':memory:');
    const insert = db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)');
    insert.run('u1', 'Ana', 'ana@example.com', 'h', 1);
    expect(() => insert.run('u2', 'Ana 2', 'ana@example.com', 'h', 1)).toThrow(/UNIQUE/);
    db.prepare('INSERT INTO extension_tokens (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)').run('t', 'u1', 1, 2);
    db.prepare('DELETE FROM users WHERE id = ?').run('u1');
    expect(db.prepare('SELECT COUNT(*) AS n FROM extension_tokens').get()!.n).toBe(0);
    db.close();
  });
});
