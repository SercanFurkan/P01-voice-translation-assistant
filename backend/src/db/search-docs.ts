import type { MeetingNotes, SearchHitKind, SearchNotesField, SessionId } from '@p01/shared';
import type { OwnerScope } from '../meetings/repository';
import { foldForSearch, toFtsQuery } from '../meetings/search-text';
import type { Database } from './database';

/** Sort position of the user-title doc: before every notes doc and transcript doc of the meeting. */
export const TITLE_ORD = -1_000_000;
const NOTES_ORD_BASE = -200_000;
const NOTES_FIELD_ORDER: Record<SearchNotesField, number> = { title: 0, overview: 1, keyPoint: 2, decision: 3, actionItem: 4, openQuestion: 5 };

export interface SearchDocInput {
  sessionId: SessionId;
  kind: SearchHitKind;
  ref: string;
  ord: number;
  segmentId?: string | null;
  startMs?: number | null;
  language?: string | null;
  notesField?: SearchNotesField | null;
  body: string;
}

/** Scope token of the documents of ownerless sessions. */
export const ANON_SCOPE_TOKEN = 'anon';

/** `u` + owner id without dashes (one alphanumeric unicode61 token for UUID owner ids), `anon` without an owner. */
export function scopeTokenOf(ownerId: string | null): string {
  return ownerId === null ? ANON_SCOPE_TOKEN : `u${ownerId.replaceAll('-', '')}`;
}

/**
 * FTS5 expression limiting a search to the documents the caller may see (ARCHITECTURE 21.13):
 * `scope_token : (...) AND body_norm : (...)`. Null for an empty scope: nothing may be queried.
 */
export function ftsSearchExpression(scope: OwnerScope, tokens: readonly string[]): string | null {
  const scopes: string[] = [];
  if (scope.userId !== null) scopes.push(`"${scopeTokenOf(scope.userId).replaceAll('"', '""')}"`);
  if (scope.includeOwnerless) scopes.push(`"${ANON_SCOPE_TOKEN}"`);
  if (scopes.length === 0 || tokens.length === 0) return null;
  return `scope_token : (${scopes.join(' OR ')}) AND body_norm : (${toFtsQuery(tokens)})`;
}

/** Insert or replace one search document; an empty or whitespace-only body removes it (ARCHITECTURE 20.3). */
export function putSearchDoc(db: Database, doc: SearchDocInput): void {
  if (doc.body.trim() === '') {
    removeSearchDoc(db, doc.sessionId, doc.kind, doc.ref);
    return;
  }
  db.prepare(
    `INSERT INTO search_docs (session_id, kind, ref, ord, segment_id, start_ms, language, notes_field, body, body_norm, scope_token)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?,
       COALESCE((SELECT 'u' || replace(owner_id, '-', '') FROM sessions WHERE id = ?), 'anon'))
     ON CONFLICT (session_id, kind, ref) DO UPDATE SET
       ord = excluded.ord, segment_id = excluded.segment_id, start_ms = excluded.start_ms, language = excluded.language,
       notes_field = excluded.notes_field, body = excluded.body, body_norm = excluded.body_norm,
       scope_token = excluded.scope_token`,
  ).run(
    doc.sessionId,
    doc.kind,
    doc.ref,
    doc.ord,
    doc.segmentId ?? null,
    doc.startMs ?? null,
    doc.language ?? null,
    doc.notesField ?? null,
    doc.body,
    foldForSearch(doc.body),
    doc.sessionId,
  );
}

export function removeSearchDoc(db: Database, sessionId: SessionId, kind: SearchHitKind, ref: string): void {
  db.prepare('DELETE FROM search_docs WHERE session_id = ? AND kind = ? AND ref = ?').run(sessionId, kind, ref);
}

/** Set or clear the user-title document of a session. */
export function putTitleDoc(db: Database, sessionId: SessionId, title: string | null): void {
  if (title === null) removeSearchDoc(db, sessionId, 'title', 'title');
  else putSearchDoc(db, { sessionId, kind: 'title', ref: 'title', ord: TITLE_ORD, body: title });
}

/** Search docs of one final notes variant. `ord` is stable per (position, field, index) so cursors survive rewrites. */
export function notesDocs(
  sessionId: SessionId,
  position: number,
  notes: MeetingNotes,
  startMsOf: (segmentId: string) => number | null,
): SearchDocInput[] {
  const docs: SearchDocInput[] = [];
  const add = (field: SearchNotesField, body: string, n: number | null, sourceIds: readonly string[]): void => {
    const first = sourceIds[0] ?? null;
    docs.push({
      sessionId,
      kind: 'notes',
      ref: `notes:${position}:${field}${n === null ? '' : `:${n}`}`,
      ord: NOTES_ORD_BASE + position * 10_000 + NOTES_FIELD_ORDER[field] * 1_000 + Math.min(n ?? 0, 999),
      segmentId: first,
      startMs: first === null ? null : startMsOf(first),
      language: notes.language,
      notesField: field,
      body,
    });
  };
  add('title', notes.title, null, []);
  add('overview', notes.overview, null, []);
  notes.keyPoints.forEach((it, i) => add('keyPoint', it.text, i, it.sourceSegmentIds));
  notes.decisions.forEach((it, i) => add('decision', it.text, i, it.sourceSegmentIds));
  notes.openQuestions.forEach((it, i) => add('openQuestion', it.text, i, it.sourceSegmentIds));
  notes.actionItems.forEach((it, i) => {
    const body = [it.task, it.owner, it.due].filter((p): p is string => typeof p === 'string' && p.trim() !== '').join(' · ');
    add('actionItem', body, i, it.sourceSegmentIds);
  });
  return docs;
}

/**
 * Make `docs` the complete set of `kind` documents of the session. Existing docs are updated in place (ids survive,
 * so paging cursors stay valid), only leftovers are deleted.
 */
export function replaceSearchDocs(db: Database, sessionId: SessionId, kind: SearchHitKind, docs: readonly SearchDocInput[]): void {
  const keep = new Set<string>();
  for (const d of docs) {
    if (d.body.trim() === '') continue;
    keep.add(d.ref);
    putSearchDoc(db, d);
  }
  for (const r of db.prepare('SELECT ref FROM search_docs WHERE session_id = ? AND kind = ?').all(sessionId, kind)) {
    if (!keep.has(String(r.ref))) removeSearchDoc(db, sessionId, kind, String(r.ref));
  }
}
