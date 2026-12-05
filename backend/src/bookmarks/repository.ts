import type { Bookmark } from '@p01/shared';
import type { Database } from '../db/database';

/** Bookmarks of the SQLite database (ARCHITECTURE §22.4). Synchronous like node:sqlite. */
export interface BookmarkRepository {
  /** By time, then creation. */
  list(sessionId: string): Bookmark[];
  get(sessionId: string, id: string): Bookmark | null;
  getByClientId(sessionId: string, clientId: string): Bookmark | null;
  count(sessionId: string): number;
  /** Creation time (ms) of the newest bookmark, or null without any. */
  newestCreatedAtMs(sessionId: string): number | null;
  insert(bookmark: Bookmark): void;
  /** Replaces note, time and segments of an existing bookmark. */
  update(bookmark: Bookmark): void;
  delete(sessionId: string, id: string): boolean;
  /** Removes every bookmark of the meeting; returns how many. */
  deleteSession(sessionId: string): number;
}

const parseRow = (row: Record<string, unknown>): Bookmark => ({
  id: String(row.id),
  sessionId: String(row.session_id),
  clientId: String(row.client_id),
  atMs: Number(row.at_ms),
  note: row.note === null ? null : String(row.note),
  segmentIds: JSON.parse(String(row.segment_ids_json)) as string[],
  createdAt: String(row.created_at),
});

export class SqliteBookmarkRepository implements BookmarkRepository {
  constructor(private readonly db: Database) {}

  list(sessionId: string): Bookmark[] {
    return this.db.prepare('SELECT * FROM bookmarks WHERE session_id = ? ORDER BY at_ms, created_at_ms, id').all(sessionId).map(parseRow);
  }

  get(sessionId: string, id: string): Bookmark | null {
    const row = this.db.prepare('SELECT * FROM bookmarks WHERE session_id = ? AND id = ?').get(sessionId, id);
    return row ? parseRow(row) : null;
  }

  getByClientId(sessionId: string, clientId: string): Bookmark | null {
    const row = this.db.prepare('SELECT * FROM bookmarks WHERE session_id = ? AND client_id = ?').get(sessionId, clientId);
    return row ? parseRow(row) : null;
  }

  count(sessionId: string): number {
    return Number(this.db.prepare('SELECT COUNT(*) AS n FROM bookmarks WHERE session_id = ?').get(sessionId)?.n ?? 0);
  }

  newestCreatedAtMs(sessionId: string): number | null {
    const row = this.db.prepare('SELECT MAX(created_at_ms) AS t FROM bookmarks WHERE session_id = ?').get(sessionId);
    return row && row.t !== null ? Number(row.t) : null;
  }

  insert(b: Bookmark): void {
    this.db
      .prepare('INSERT INTO bookmarks (id, session_id, client_id, at_ms, note, segment_ids_json, created_at, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(b.id, b.sessionId, b.clientId, b.atMs, b.note, JSON.stringify(b.segmentIds), b.createdAt, Date.parse(b.createdAt));
  }

  update(b: Bookmark): void {
    this.db.prepare('UPDATE bookmarks SET at_ms = ?, note = ?, segment_ids_json = ? WHERE session_id = ? AND id = ?').run(b.atMs, b.note, JSON.stringify(b.segmentIds), b.sessionId, b.id);
  }

  delete(sessionId: string, id: string): boolean {
    return Number(this.db.prepare('DELETE FROM bookmarks WHERE session_id = ? AND id = ?').run(sessionId, id).changes) > 0;
  }

  deleteSession(sessionId: string): number {
    return Number(this.db.prepare('DELETE FROM bookmarks WHERE session_id = ?').run(sessionId).changes);
  }
}

/** In memory, for unit tests of sessions that run without a database. */
export class MemoryBookmarkRepository implements BookmarkRepository {
  private readonly rows = new Map<string, Bookmark>();

  private of(sessionId: string): Bookmark[] {
    return [...this.rows.values()].filter((b) => b.sessionId === sessionId);
  }

  list(sessionId: string): Bookmark[] {
    return this.of(sessionId)
      .map((b) => structuredClone(b))
      .sort((a, b) => a.atMs - b.atMs || Date.parse(a.createdAt) - Date.parse(b.createdAt) || a.id.localeCompare(b.id));
  }

  get(sessionId: string, id: string): Bookmark | null {
    const b = this.rows.get(id);
    return b && b.sessionId === sessionId ? structuredClone(b) : null;
  }

  getByClientId(sessionId: string, clientId: string): Bookmark | null {
    const b = this.of(sessionId).find((x) => x.clientId === clientId);
    return b ? structuredClone(b) : null;
  }

  count(sessionId: string): number {
    return this.of(sessionId).length;
  }

  newestCreatedAtMs(sessionId: string): number | null {
    const times = this.of(sessionId).map((b) => Date.parse(b.createdAt));
    return times.length > 0 ? Math.max(...times) : null;
  }

  insert(b: Bookmark): void {
    this.rows.set(b.id, structuredClone(b));
  }

  update(b: Bookmark): void {
    if (this.rows.has(b.id)) this.rows.set(b.id, structuredClone(b));
  }

  delete(sessionId: string, id: string): boolean {
    const b = this.rows.get(id);
    return b !== undefined && b.sessionId === sessionId && this.rows.delete(id);
  }

  deleteSession(sessionId: string): number {
    const ids = this.of(sessionId).map((b) => b.id);
    for (const id of ids) this.rows.delete(id);
    return ids.length;
  }
}
