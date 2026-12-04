import type { Database } from './database';

const txDepth = new WeakMap<Database, number>();

/** Run `fn` in a transaction; nested calls join the outer one. Rolls back and rethrows on error. */
export function withTransaction<T>(db: Database, fn: () => T, mode: 'IMMEDIATE' | 'DEFERRED' = 'IMMEDIATE'): T {
  const depth = txDepth.get(db) ?? 0;
  if (depth > 0) return fn();
  db.exec(`BEGIN ${mode}`);
  txDepth.set(db, 1);
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* the transaction is already gone */
    }
    throw err;
  } finally {
    txDepth.set(db, 0);
  }
}
