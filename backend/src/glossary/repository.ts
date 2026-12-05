import { randomUUID } from 'node:crypto';
import type { Glossary, GlossaryEntry, GlossarySummary } from '@p01/shared';
import type { Database } from '../db/database';
import type { OwnerScope } from '../meetings/repository';

/** Glossaries of the SQLite database (ARCHITECTURE §22.2). Synchronous like node:sqlite. */
export interface GlossaryRepository {
  /** Newest first. */
  list(scope: OwnerScope): GlossarySummary[];
  /** Any owner: the caller checks access. Null for an unknown id. */
  get(id: string): Glossary | null;
  /** Number of glossaries of one owner (null = ownerless). */
  countOwnedBy(ownerId: string | null): number;
  create(ownerId: string | null, name: string, entries: GlossaryEntry[]): Glossary;
  /** Null for an unknown id. */
  update(id: string, name: string, entries: GlossaryEntry[]): Glossary | null;
  delete(id: string): boolean;
  /** Every glossary of the account, oldest first (account export). */
  listOwnedBy(ownerId: string): Glossary[];
  /** Deletes all glossaries of the account; returns how many. */
  deleteOwnedBy(ownerId: string): number;
}

type Row = Record<string, unknown>;

function toGlossary(row: Row): Glossary {
  return {
    id: String(row.id),
    ownerId: row.owner_id === null ? null : String(row.owner_id),
    name: String(row.name),
    entries: JSON.parse(String(row.entries_json)) as GlossaryEntry[],
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

export class SqliteGlossaryRepository implements GlossaryRepository {
  constructor(
    private readonly db: Database,
    private readonly now: () => number = Date.now,
  ) {}

  list(scope: OwnerScope): GlossarySummary[] {
    const where: string[] = [];
    const args: string[] = [];
    if (scope.userId !== null) {
      where.push('owner_id = ?');
      args.push(scope.userId);
    }
    if (scope.includeOwnerless) where.push('owner_id IS NULL');
    if (where.length === 0) return [];
    return this.db
      .prepare(
        `SELECT id, name, entry_count, created_at, updated_at FROM glossaries WHERE ${where.join(' OR ')}
         ORDER BY created_at_ms DESC, id DESC`,
      )
      .all(...args)
      .map((r) => ({
        id: String(r.id),
        name: String(r.name),
        entryCount: Number(r.entry_count),
        createdAt: String(r.created_at),
        updatedAt: String(r.updated_at),
      }));
  }

  get(id: string): Glossary | null {
    const row = this.db.prepare('SELECT * FROM glossaries WHERE id = ?').get(id);
    return row ? toGlossary(row) : null;
  }

  countOwnedBy(ownerId: string | null): number {
    const row =
      ownerId === null
        ? this.db.prepare('SELECT COUNT(*) AS n FROM glossaries WHERE owner_id IS NULL').get()
        : this.db.prepare('SELECT COUNT(*) AS n FROM glossaries WHERE owner_id = ?').get(ownerId);
    return Number(row?.n ?? 0);
  }

  create(ownerId: string | null, name: string, entries: GlossaryEntry[]): Glossary {
    const ms = this.now();
    const at = new Date(ms).toISOString();
    const id = randomUUID();
    this.db
      .prepare(
        `INSERT INTO glossaries (id, owner_id, name, entries_json, entry_count, created_at, created_at_ms, updated_at, updated_at_ms)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, ownerId, name, JSON.stringify(entries), entries.length, at, ms, at, ms);
    return { id, ownerId, name, entries, createdAt: at, updatedAt: at };
  }

  update(id: string, name: string, entries: GlossaryEntry[]): Glossary | null {
    const ms = this.now();
    const at = new Date(ms).toISOString();
    const res = this.db
      .prepare('UPDATE glossaries SET name = ?, entries_json = ?, entry_count = ?, updated_at = ?, updated_at_ms = ? WHERE id = ?')
      .run(name, JSON.stringify(entries), entries.length, at, ms, id);
    return Number(res.changes) > 0 ? this.get(id) : null;
  }

  delete(id: string): boolean {
    return Number(this.db.prepare('DELETE FROM glossaries WHERE id = ?').run(id).changes) > 0;
  }

  listOwnedBy(ownerId: string): Glossary[] {
    return this.db
      .prepare('SELECT * FROM glossaries WHERE owner_id = ? ORDER BY created_at_ms ASC, id ASC')
      .all(ownerId)
      .map(toGlossary);
  }

  deleteOwnedBy(ownerId: string): number {
    return Number(this.db.prepare('DELETE FROM glossaries WHERE owner_id = ?').run(ownerId).changes);
  }
}
