import type { LanguageCode, NotesInfo, NotesStatus, SearchHitKind, SearchNotesField, SessionId, SessionListItem, SessionState } from '@p01/shared';
import type { Database } from '../db/database';
import { ftsSearchExpression, putTitleDoc } from '../db/search-docs';
import { withTransaction } from '../db/tx';
import type {
  ExpiredCursor,
  ListCursor,
  MeetingRepository,
  OwnerScope,
  SearchCursor,
  SearchPage,
  SearchQuery,
  SearchRow,
  SessionListPage,
  SessionListQuery,
  SessionMeta,
} from './repository';

type Row = Record<string, string | number | bigint | Uint8Array | null>;
type Param = string | number;

const MAX_SPEAKER_NAMES = 20;
const LIVE_STATES: ReadonlySet<string> = new Set(['active', 'detached', 'ending']);

const str = (v: unknown): string => String(v);
const TOKEN_RE = /^[\p{L}\p{N}]{2,}$/u;

/** `search` got tokens that did not come from `searchTokens` (a programming error, never user input). */
export class InvalidSearchTokensError extends Error {
  constructor() {
    super('search tokens must be 1..8 folded words of letters and digits');
    this.name = 'InvalidSearchTokensError';
  }
}

/** SQL fragment + parameters limiting `owner_id` of `column` to what the caller may see (mirrors canAccessSession). */
function scopeClause(scope: OwnerScope, column: string): { sql: string; params: Param[] } {
  const parts: string[] = [];
  const params: Param[] = [];
  if (scope.userId !== null) {
    parts.push(`${column} = ?`);
    params.push(scope.userId);
  }
  if (scope.includeOwnerless) parts.push(`${column} IS NULL`);
  return { sql: parts.length ? `(${parts.join(' OR ')})` : '(0)', params };
}

/** The only module besides db-session-store.ts that runs SQL on meeting tables (ARCHITECTURE 20.1). */
export class SqliteMeetingRepository implements MeetingRepository {
  constructor(private readonly db: Database) {}

  listSessions(query: SessionListQuery): SessionListPage {
    const scope = scopeClause(query.scope, 's.owner_id');
    const where: string[] = [scope.sql];
    const params: Param[] = [...scope.params];
    if (query.after) {
      where.push('(s.started_at_ms < ? OR (s.started_at_ms = ? AND s.id < ?))');
      params.push(query.after.startedAtMs, query.after.startedAtMs, query.after.sessionId);
    }
    if (query.fromMs !== null) {
      where.push('s.started_at_ms >= ?');
      params.push(query.fromMs);
    }
    if (query.toMs !== null) {
      where.push('s.started_at_ms < ?');
      params.push(query.toMs);
    }
    if (query.language !== null) {
      where.push('(s.source_language = ? OR s.target_language = ?)');
      params.push(query.language, query.language);
    }
    const rows = this.db
      .prepare(
        `SELECT s.id, s.state, s.config_json, s.started_at, s.started_at_ms, s.ended_at, s.ended_at_ms, s.duration_ms,
           s.primary_notes_status, s.notes_info_json, s.title,
           (SELECT COUNT(*) FROM segments g WHERE g.session_id = s.id) AS segment_count,
           (SELECT g.end_ms FROM segments g WHERE g.session_id = s.id ORDER BY g.idx DESC LIMIT 1) AS last_end_ms
         FROM sessions s WHERE ${where.join(' AND ')}
         ORDER BY s.started_at_ms DESC, s.id DESC LIMIT ?`,
      )
      .all(...params, query.limit + 1) as Row[];
    const page = rows.slice(0, query.limit);
    const items = page.map((r) => this.toItem(r, query.loadedIds));
    const last = page[page.length - 1];
    const next: ListCursor | null =
      rows.length > query.limit && last ? { startedAtMs: Number(last.started_at_ms), sessionId: str(last.id) } : null;
    return { items, next };
  }

  search(query: SearchQuery): SearchPage {
    if (query.tokens.length === 0) return { rows: [], next: null };
    if (query.tokens.length > 8 || !query.tokens.every((t) => TOKEN_RE.test(t))) throw new InvalidSearchTokensError();
    const scope = scopeClause(query.scope, 's.owner_id');
    // The FTS expression carries the owner scope token, so MATCH only walks the caller's documents (§21.13).
    const fts = ftsSearchExpression(query.scope, query.tokens);
    if (fts === null) return { rows: [], next: null };
    // The SQL owner filter stays as defence in depth.
    const where: string[] = ['search_fts MATCH ?', scope.sql];
    const params: Param[] = [fts, ...scope.params];
    const c = query.after;
    if (c) {
      where.push(
        `(s.started_at_ms < ? OR (s.started_at_ms = ? AND (s.id < ? OR (s.id = ? AND (d.ord > ? OR (d.ord = ? AND d.id > ?))))))`,
      );
      params.push(c.startedAtMs, c.startedAtMs, c.sessionId, c.sessionId, c.ord, c.ord, c.docId);
    }
    const rows = this.db
      .prepare(
        `SELECT d.id AS doc_id, d.session_id, d.kind, d.ord, d.segment_id, d.start_ms, d.language, d.notes_field, d.body,
           s.started_at, s.started_at_ms
         FROM search_fts
         JOIN search_docs d ON d.id = search_fts.rowid
         JOIN sessions s ON s.id = d.session_id
         WHERE ${where.join(' AND ')}
         ORDER BY s.started_at_ms DESC, s.id DESC, d.ord ASC, d.id ASC LIMIT ?`,
      )
      .all(...params, query.limit + 1) as Row[];
    const page = rows.slice(0, query.limit);
    const titles = new Map<string, string | null>();
    const out: SearchRow[] = page.map((r) => {
      const sessionId = str(r.session_id);
      if (!titles.has(sessionId)) titles.set(sessionId, this.displayTitle(sessionId).title);
      return {
        sessionId,
        sessionTitle: titles.get(sessionId) ?? null,
        sessionStartedAt: str(r.started_at),
        kind: str(r.kind) as SearchHitKind,
        segmentId: r.segment_id === null ? null : str(r.segment_id),
        startMs: r.start_ms === null ? null : Number(r.start_ms),
        language: r.language === null ? null : (str(r.language) as LanguageCode),
        notesField: r.notes_field === null ? null : (str(r.notes_field) as SearchNotesField),
        text: str(r.body),
      };
    });
    const last = page[page.length - 1];
    const next: SearchCursor | null =
      rows.length > query.limit && last
        ? { startedAtMs: Number(last.started_at_ms), sessionId: str(last.session_id), ord: Number(last.ord), docId: Number(last.doc_id) }
        : null;
    return { rows: out, next };
  }

  getMeta(sessionId: SessionId): SessionMeta | null {
    const r = this.db
      .prepare('SELECT id, owner_id, state, started_at_ms, ended_at_ms, title FROM sessions WHERE id = ?')
      .get(sessionId) as Row | undefined;
    if (!r) return null;
    const { title, custom } = this.displayTitle(sessionId, r.title === null ? null : str(r.title));
    return {
      sessionId,
      ownerId: r.owner_id === null ? null : str(r.owner_id),
      storedState: str(r.state) as SessionState,
      startedAtMs: Number(r.started_at_ms),
      endedAtMs: r.ended_at_ms === null ? null : Number(r.ended_at_ms),
      title,
      customTitle: custom,
    };
  }

  setTitle(sessionId: SessionId, title: string | null): SessionMeta | null {
    withTransaction(this.db, () => {
      const res = this.db.prepare('UPDATE sessions SET title = ?, updated_at = ? WHERE id = ?').run(title, Date.now(), sessionId);
      if (Number(res.changes) > 0) putTitleDoc(this.db, sessionId, title);
    });
    return this.getMeta(sessionId);
  }

  deleteSession(sessionId: SessionId): boolean {
    return withTransaction(this.db, () => {
      // Explicit, in dependency order; the foreign key cascades are only the safety net. legacy_imports stays.
      for (const table of ['search_docs', 'translations', 'extra_translations', 'segments', 'notes', 'speakers', 'consent_records']) {
        this.db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sessionId);
      }
      return Number(this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId).changes) > 0;
    });
  }

  sessionIdsOwnedBy(userId: string): SessionId[] {
    return this.db
      .prepare('SELECT id FROM sessions WHERE owner_id = ? ORDER BY started_at_ms ASC, id ASC')
      .all(userId)
      .map((r) => str(r.id));
  }

  expiredSessionIds(cutoffMs: number, limit: number, after: ExpiredCursor | null = null): SessionId[] {
    return this.db
      .prepare(
        `SELECT id FROM sessions WHERE COALESCE(ended_at_ms, started_at_ms) < ?
           AND (? IS NULL OR COALESCE(ended_at_ms, started_at_ms) > ? OR (COALESCE(ended_at_ms, started_at_ms) = ? AND id > ?))
         ORDER BY COALESCE(ended_at_ms, started_at_ms) ASC, id ASC LIMIT ?`,
      )
      .all(cutoffMs, after?.endedOrStartedMs ?? null, after?.endedOrStartedMs ?? 0, after?.endedOrStartedMs ?? 0, after?.sessionId ?? '', limit)
      .map((r) => str(r.id));
  }

  // ------------------------------------------------------------------------------------------------------------

  private toItem(r: Row, loadedIds: ReadonlySet<SessionId>): SessionListItem {
    const id = str(r.id);
    const loaded = loadedIds.has(id);
    const stored = str(r.state) as SessionState;
    const config = JSON.parse(str(r.config_json)) as {
      sourceLanguage: LanguageCode;
      targetLanguage: LanguageCode;
      bidirectional: boolean;
      notesLanguages: LanguageCode[];
    };
    const ended = r.ended_at_ms !== null;
    const durationMs = ended
      ? Math.max(0, Number(r.ended_at_ms) - Number(r.started_at_ms))
      : Math.max(Number(r.duration_ms), r.last_end_ms === null ? 0 : Number(r.last_end_ms));
    let notesStatus = str(r.primary_notes_status) as NotesStatus;
    if (!loaded && notesStatus === 'pending') notesStatus = 'failed';
    if (!loaded && notesStatus === 'ready') {
      // Like a load: a ready primary variant without its stored final notes cannot be served.
      const primary = (JSON.parse(str(r.notes_info_json)) as NotesInfo).variants[0];
      const row = primary
        ? this.db.prepare("SELECT 1 AS x FROM notes WHERE session_id = ? AND kind = 'final' AND language = ?").get(id, primary.language)
        : undefined;
      if (!row) notesStatus = 'failed';
    }
    const { title, custom } = this.displayTitle(id, r.title === null ? null : str(r.title), JSON.parse(str(r.notes_info_json)) as NotesInfo);
    return {
      sessionId: id,
      title,
      customTitle: custom,
      state: !loaded && LIVE_STATES.has(stored) ? 'failed' : stored,
      startedAt: str(r.started_at),
      endedAt: r.ended_at === null ? null : str(r.ended_at),
      durationMs,
      sourceLanguage: config.sourceLanguage,
      targetLanguage: config.targetLanguage,
      bidirectional: config.bidirectional,
      notesLanguages: config.notesLanguages,
      segmentCount: Number(r.segment_count),
      notesStatus,
      speakerNames: this.speakerNames(id),
    };
  }

  /** Active speakers (roots referenced by a segment) in ordinal order, current names (ARCHITECTURE 17.8), at most 20. */
  private speakerNames(sessionId: SessionId): string[] {
    const speakers = this.db
      .prepare('SELECT id, ordinal, label, display_name, merged_into FROM speakers WHERE session_id = ? ORDER BY ordinal')
      .all(sessionId) as Row[];
    if (speakers.length === 0) return [];
    const byId = new Map(speakers.map((s) => [str(s.id), s]));
    const roots = new Set<string>();
    for (const r of this.db.prepare('SELECT DISTINCT speaker_id FROM segments WHERE session_id = ? AND speaker_id IS NOT NULL').all(sessionId)) {
      let cur = byId.get(str(r.speaker_id));
      for (let hops = 0; cur && cur.merged_into !== null && hops < speakers.length; hops++) {
        const next = byId.get(str(cur.merged_into));
        if (!next) break; // dangling merge target: the speaker counts as itself
        cur = next;
      }
      if (cur) roots.add(str(cur.id));
    }
    return speakers
      .filter((s) => roots.has(str(s.id)))
      .slice(0, MAX_SPEAKER_NAMES)
      .map((s) => (s.display_name !== null ? str(s.display_name) : str(s.label)));
  }

  /** ARCHITECTURE 20.8: user title, else first ready final variant's title, else the live draft's, else null. */
  private displayTitle(
    sessionId: SessionId,
    userTitle?: string | null,
    notesInfo?: NotesInfo,
  ): { title: string | null; custom: boolean } {
    let user = userTitle;
    let info = notesInfo;
    if (user === undefined || info === undefined) {
      const r = this.db.prepare('SELECT title, notes_info_json FROM sessions WHERE id = ?').get(sessionId) as Row | undefined;
      if (!r) return { title: null, custom: false };
      user = r.title === null ? null : str(r.title);
      info = JSON.parse(str(r.notes_info_json)) as NotesInfo;
    }
    if (user !== null && user !== undefined) return { title: user, custom: true };
    const notes = this.db.prepare('SELECT kind, language, title FROM notes WHERE session_id = ?').all(sessionId) as Row[];
    for (const v of info.variants) {
      if (v.status !== 'ready') continue;
      const n = notes.find((x) => x.kind === 'final' && x.language === v.language);
      if (n) return { title: str(n.title), custom: false };
    }
    const live = notes.find((x) => x.kind === 'live');
    return { title: live ? str(live.title) : null, custom: false };
  }
}
