import { cpSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { parseConfig } from '../src/config';
import { openDatabase } from '../src/db/database';
import { silentLogger } from '../src/log';
import { SqliteMeetingRepository } from '../src/meetings/sqlite-repository';
import { DbSessionStore } from '../src/storage/db-session-store';
import { createSessionStorage } from '../src/storage/factory';
import { FileSessionStore } from '../src/storage/session-store';
import { SAMPLE_ID, SAMPLE_SEGMENTS, sampleView } from './helpers/sample';
import { makeTmpDir } from './helpers/tmp';

const V1 = fileURLToPath(new URL('./fixtures/legacy-v1/', import.meta.url));
const ZEROS = { imported: 0, alreadyImported: 0, failed: 0, ownerMissing: 0 };

function config(env: Record<string, string>, dataDir = makeTmpDir('p01-factory-')) {
  return parseConfig({ DATA_DIR: dataDir, ...env });
}

describe('createSessionStorage', () => {
  it('files: FileSessionStore, no repository, importLegacy resolves zeros without touching anything', async () => {
    const db = openDatabase(':memory:');
    const storage = createSessionStorage({ config: config({ STORAGE_BACKEND: 'files' }), db, log: silentLogger });
    expect(storage.backend).toBe('files');
    expect(storage.store).toBeInstanceOf(FileSessionStore);
    expect(storage.repository).toBeNull();
    expect(await storage.importLegacy()).toEqual(ZEROS);
    expect(Number(db.prepare('SELECT COUNT(*) AS n FROM sessions').get()!.n)).toBe(0);
  });

  it('db (the default): DbSessionStore and SqliteMeetingRepository on the given connection, works with :memory:', async () => {
    const db = openDatabase(':memory:');
    const storage = createSessionStorage({ config: config({ DATABASE_PATH: ':memory:' }), db, log: silentLogger });
    expect(storage.backend).toBe('db');
    expect(storage.store).toBeInstanceOf(DbSessionStore);
    expect(storage.repository).toBeInstanceOf(SqliteMeetingRepository);
    await storage.store.init(sampleView());
    await storage.store.appendSegment(SAMPLE_ID, SAMPLE_SEGMENTS[0]!);
    // the repository sees what the store wrote through the same connection
    const page = storage.repository!.listSessions({
      scope: { userId: null, includeOwnerless: true },
      limit: 10,
      after: null,
      fromMs: null,
      toMs: null,
      language: null,
      loadedIds: new Set(),
    });
    expect(page.items.map((i) => [i.sessionId, i.segmentCount])).toEqual([[SAMPLE_ID, 1]]);
  });

  it('db: importLegacy runs the importer once; the second call imports nothing', async () => {
    const dataDir = makeTmpDir('p01-factory-');
    mkdirSync(join(dataDir, 'sessions'), { recursive: true });
    const id = 'aaaaaaaa-0000-4000-8000-000000000001';
    cpSync(join(V1, id), join(dataDir, 'sessions', id), { recursive: true });
    const db = openDatabase(':memory:');
    const storage = createSessionStorage({ config: config({ STORAGE_BACKEND: 'db' }, dataDir), db, log: silentLogger });
    expect(await storage.importLegacy()).toEqual({ ...ZEROS, imported: 1 });
    expect(await storage.importLegacy()).toEqual({ ...ZEROS, alreadyImported: 1 });
    expect((await storage.store.load(id))!.finalNotes).toHaveLength(1);
  });

  it('passes the hooks to the store that the pipeline writes through', async () => {
    const onWriteError = vi.fn();
    const db = openDatabase(':memory:');
    const storage = createSessionStorage({ config: config({}), db, log: silentLogger, hooks: { onWriteError } });
    await storage.store.init(sampleView());
    await storage.store.writeRecord(sampleView({ state: 'bogus' as never }));
    expect(onWriteError).toHaveBeenCalledTimes(1);
    const files = createSessionStorage({ config: config({ STORAGE_BACKEND: 'files' }), db, log: silentLogger, hooks: { onWriteError } });
    expect(files.store).toBeInstanceOf(FileSessionStore);
  });
});
