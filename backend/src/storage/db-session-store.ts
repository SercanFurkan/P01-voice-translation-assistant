import type {
  ConsentRecord,
  MeetingNotes,
  SearchHitKind,
  SearchNotesField,
  SegmentTranslation,
  SessionId,
  TranscriptSegment,
} from '@p01/shared';
import type { Database } from '../db/database';
import type { Logger } from '../log';
import { foldForSearch } from '../meetings/search-text';
import type { SessionView } from '../session/view';
import type { SpeakersFile } from '../speakers/registry';
import { buildRestoredView, normalizeNotes, normalizeSegments } from './restore';
import { isValidSessionId, type SessionStore, type StoreHooks } from './session-store';

// ---------------------------------------------------------------------------------------------------------------
// Shared helpers (also used by sqlite-repository.ts and the importer)
// ---------------------------------------------------------------------------------------------------------------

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

/** Insert or replace one search document; an empty or whitespace-only body removes it (ARCHITECTURE 20.3). */
export function putSearchDoc(db: Database, doc: SearchDocInput): void {
  if (doc.body.trim() === '') {
    removeSearchDoc(db, doc.sessionId, doc.kind, doc.ref);
    return;
  }
  db.prepare(
    `INSERT INTO search_docs (session_id, kind, ref, ord, segment_id, start_ms, language, notes_field, body, body_norm)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (session_id, kind, ref) DO UPDATE SET
       ord = excluded.ord, segment_id = excluded.segment_id, start_ms = excluded.start_ms, language = excluded.language,
       notes_field = excluded.notes_field, body = excluded.body, body_norm = excluded.body_norm`,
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
  );
}

export function removeSearchDoc(db: Database, sessionId: SessionId, kind: SearchHitKind, ref: string): void {
  db.prepare('DELETE FROM search_docs WHERE session_id = ? AND kind = ? AND ref = ?').run(sessionId, kind, ref);
}

/** Set or clear the user-title document of a session. */
export function putTitleDoc(db: Database, sessionId: SessionId, title: string | null): void {
  if (title === null) removeSearchDoc(db, sessionId, 'title', 'title');
  else putSearchDoc(db, { sessionId, kind: 'title', ref: 'title', ord: -2, body: title });
}

function notesDocs(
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
      ord: -1,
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

type Row = Record<string, string | number | bigint | Uint8Array | null>;
const str = (v: unknown): string => String(v);

export interface ImportOptions {
  layout: 'v1' | 'v2';
}

// ---------------------------------------------------------------------------------------------------------------
// DbSessionStore
// ---------------------------------------------------------------------------------------------------------------

/**
 * SQLite implementation of {@link SessionStore} (ARCHITECTURE 20.5). `node:sqlite` is synchronous, so every write
 * is applied and committed inside the call; the returned promise is already settled. Writes for a session that
 * has no row (deleted) are no-ops, only `init` creates the row.
 */
export class DbSessionStore implements SessionStore {
  private readonly dirty = new Set<SessionId>();

  constructor(
    private readonly db: Database,
    private readonly log: Logger,
    private readonly hooks: StoreHooks = {},
  ) {}

  isDirty(id: SessionId): boolean {
    return this.dirty.has(id);
  }

  clearDirty(id: SessionId): void {
    this.dirty.delete(id);
  }

  async flush(_id: SessionId): Promise<void> {
    void _id;
  }

  init(view: SessionView): Promise<boolean> {
    return this.run(view.sessionId, false, () => {
      this.upsertSession(view, null);
      this.putConsent(view.sessionId, view.consent ?? null);
    });
  }

  writeRecord(view: SessionView): Promise<boolean> {
    return this.run(view.sessionId, true, () => {
      this.db
        .prepare(
          `UPDATE sessions SET state = ?, config_json = ?, source_language = ?, target_language = ?, ended_at = ?, ended_at_ms = ?,
             end_reason = ?, duration_ms = ?, notes_info_json = ?, primary_notes_status = ?, updated_at = ? WHERE id = ?`,
        )
        .run(
          view.state,
          JSON.stringify(view.config),
          view.config.sourceLanguage,
          view.config.targetLanguage,
          view.endedAt,
          view.endedAt === null ? null : Date.parse(view.endedAt),
          view.endReason,
          view.durationMs,
          JSON.stringify(view.notes),
          view.notes.variants[0]?.status ?? 'none',
          Date.now(),
          view.sessionId,
        );
    });
  }

  appendSegment(id: SessionId, segment: TranscriptSegment): Promise<boolean> {
    return this.run(id, true, () => this.putSegment(id, segment));
  }

  appendTranslation(id: SessionId, segmentId: string, translation: SegmentTranslation): Promise<boolean> {
    return this.run(id, true, () => this.putTranslation(id, segmentId, translation));
  }

  rewriteSegments(id: SessionId, segments: readonly TranscriptSegment[]): Promise<boolean> {
    return this.run(id, true, () => {
      this.db.prepare('DELETE FROM segments WHERE session_id = ?').run(id);
      this.db.prepare("DELETE FROM search_docs WHERE session_id = ? AND kind IN ('segment','translation')").run(id);
      for (const s of segments) this.putSegment(id, s);
      this.dirty.delete(id);
    });
  }

  /** Transcripts are rendered on demand (ARCHITECTURE 20.7). */
  writeTranscripts(_id: SessionId, _markdown: string, _text: string): Promise<boolean> {
    void _id;
    void _markdown;
    void _text;
    return Promise.resolve(true);
  }

  writeSpeakers(id: SessionId, file: SpeakersFile): Promise<boolean> {
    return this.run(id, true, () => this.replaceSpeakers(id, file));
  }

  writeNotes(
    id: SessionId,
    file: { live: MeetingNotes | null; final: MeetingNotes[]; speakersRevision?: number },
    _markdown: string | null = null,
  ): Promise<boolean> {
    void _markdown;
    return this.run(id, true, () => this.replaceNotes(id, file));
  }

  /**
   * Import a view loaded from legacy folders: every row, the search docs and the `legacy_imports` row in one
   * transaction. Throws on failure (the caller counts it as failed); nothing is left behind then.
   */
  importView(view: SessionView, layout: 'v1' | 'v2'): void {
    withTransaction(this.db, () => {
      const id = view.sessionId;
      this.upsertSession(view, layout);
      this.putConsent(id, view.consent ?? null);
      for (const s of view.segments) this.putSegment(id, s);
      this.replaceNotes(id, {
        live: view.liveNotes,
        final: view.finalNotes,
        ...(view.notesSpeakersRevision !== undefined ? { speakersRevision: view.notesSpeakersRevision } : {}),
      });
      if (view.speakerState) this.replaceSpeakers(id, view.speakerState);
      this.db
        .prepare('INSERT INTO legacy_imports (session_id, layout, imported_at) VALUES (?, ?, ?)')
        .run(id, layout, Date.now());
    });
  }

  load(id: SessionId): Promise<SessionView | null> {
    if (!isValidSessionId(id)) return Promise.resolve(null);
    try {
      return Promise.resolve(withTransaction(this.db, () => this.loadSync(id), 'DEFERRED'));
    } catch (err) {
      this.log.error('storage load failed', { sessionId: id, ...errInfo(err) });
      return Promise.resolve(null);
    }
  }

  // ------------------------------------------------------------------------------------------------------------

  private run(id: SessionId, requireRow: boolean, op: () => void): Promise<boolean> {
    try {
      withTransaction(this.db, () => {
        if (requireRow && !this.exists(id)) {
          this.log.debug('storage write skipped: session is gone', { sessionId: id });
          return;
        }
        op();
      });
      return Promise.resolve(true);
    } catch (err) {
      this.dirty.add(id);
      this.log.error('storage write failed', { sessionId: id, ...errInfo(err) });
      try {
        this.hooks.onWriteError?.(id, err);
      } catch {
        /* hook errors must not break the caller */
      }
      return Promise.resolve(false);
    }
  }

  private exists(id: SessionId): boolean {
    return this.db.prepare('SELECT 1 AS x FROM sessions WHERE id = ?').get(id) !== undefined;
  }

  private upsertSession(view: SessionView, importedFrom: 'v1' | 'v2' | null): void {
    const now = Date.now();
    this.db
      .prepare(
        `INSERT INTO sessions (id, owner_id, state, config_json, source_language, target_language, started_at, started_at_ms,
           ended_at, ended_at_ms, end_reason, duration_ms, notes_info_json, primary_notes_status, imported_from, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (id) DO UPDATE SET
           state = excluded.state, config_json = excluded.config_json, source_language = excluded.source_language,
           target_language = excluded.target_language, ended_at = excluded.ended_at, ended_at_ms = excluded.ended_at_ms,
           end_reason = excluded.end_reason, duration_ms = excluded.duration_ms, notes_info_json = excluded.notes_info_json,
           primary_notes_status = excluded.primary_notes_status, updated_at = excluded.updated_at`,
      )
      .run(
        view.sessionId,
        view.ownerId ?? null,
        view.state,
        JSON.stringify(view.config),
        view.config.sourceLanguage,
        view.config.targetLanguage,
        view.startedAt,
        Date.parse(view.startedAt),
        view.endedAt,
        view.endedAt === null ? null : Date.parse(view.endedAt),
        view.endReason,
        view.durationMs,
        JSON.stringify(view.notes),
        view.notes.variants[0]?.status ?? 'none',
        importedFrom,
        now,
        now,
      );
  }

  private putConsent(id: SessionId, consent: ConsentRecord | null): void {
    if (!consent) return;
    this.db
      .prepare(
        `INSERT OR REPLACE INTO consent_records (session_id, user_id, notice_version, method, confirmed_at, recorded_at, consent_json)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(id, consent.userId, consent.noticeVersion, consent.method, consent.confirmedAt, consent.recordedAt, JSON.stringify(consent));
  }

  /** Upsert a segment (fields merge like the file store's later events) and its search docs. */
  private putSegment(id: SessionId, segment: TranscriptSegment): void {
    const { translation, ...rest } = segment as TranscriptSegment & { translation?: SegmentTranslation | null };
    // A null translation stays in the json (lossless round trip); a real one lives in `translations`.
    const incoming: Record<string, unknown> = { ...rest, ...(translation === null ? { translation: null } : {}) };
    const existing = this.db.prepare('SELECT segment_json FROM segments WHERE session_id = ? AND id = ?').get(id, segment.id);
    const merged = existing ? { ...(JSON.parse(str(existing.segment_json)) as object), ...incoming } : incoming;
    const m = merged as unknown as TranscriptSegment;
    this.db
      .prepare(
        `INSERT INTO segments (session_id, id, idx, start_ms, end_ms, language, speaker_id, segment_json)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT (session_id, id) DO UPDATE SET idx = excluded.idx, start_ms = excluded.start_ms, end_ms = excluded.end_ms,
           language = excluded.language, speaker_id = excluded.speaker_id, segment_json = excluded.segment_json`,
      )
      .run(id, m.id, m.index, m.startMs, m.endMs, m.language ?? null, m.speakerId ?? null, JSON.stringify(merged));
    putSearchDoc(this.db, {
      sessionId: id,
      kind: 'segment',
      ref: m.id,
      ord: 2 * m.index,
      segmentId: m.id,
      startMs: m.startMs,
      language: m.language ?? null,
      body: m.text,
    });
    if (translation === null) this.db.prepare('DELETE FROM translations WHERE session_id = ? AND segment_id = ?').run(id, m.id);
    else if (translation !== undefined) this.putTranslation(id, m.id, translation);
    else this.syncTranslationDoc(id, m.id);
  }

  private putTranslation(id: SessionId, segmentId: string, t: SegmentTranslation): void {
    const seg = this.db.prepare('SELECT 1 AS x FROM segments WHERE session_id = ? AND id = ?').get(id, segmentId);
    if (!seg) return; // unknown segment: ignored, like the file store
    this.db
      .prepare(
        `INSERT INTO translations (session_id, segment_id, status, language, translation_json) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (session_id, segment_id) DO UPDATE SET status = excluded.status, language = excluded.language,
           translation_json = excluded.translation_json`,
      )
      .run(id, segmentId, t.status, t.language, JSON.stringify(t));
    this.syncTranslationDoc(id, segmentId);
  }

  /** The translation doc exists only while the translation is `done` with text. */
  private syncTranslationDoc(id: SessionId, segmentId: string): void {
    const row = this.db
      .prepare(
        `SELECT s.idx, s.start_ms, t.translation_json FROM segments s
         LEFT JOIN translations t ON t.session_id = s.session_id AND t.segment_id = s.id
         WHERE s.session_id = ? AND s.id = ?`,
      )
      .get(id, segmentId);
    if (!row) return;
    const t = row.translation_json === null ? null : (JSON.parse(str(row.translation_json)) as SegmentTranslation);
    if (!t || t.status !== 'done' || typeof t.text !== 'string') {
      removeSearchDoc(this.db, id, 'translation', segmentId);
      return;
    }
    putSearchDoc(this.db, {
      sessionId: id,
      kind: 'translation',
      ref: segmentId,
      ord: 2 * Number(row.idx) + 1,
      segmentId,
      startMs: Number(row.start_ms),
      language: t.language,
      body: t.text,
    });
  }

  private replaceSpeakers(id: SessionId, file: SpeakersFile): void {
    this.db.prepare('DELETE FROM speakers WHERE session_id = ?').run(id);
    const insert = this.db.prepare(
      `INSERT INTO speakers (session_id, id, ordinal, label, display_name, origin, base_origin, merged_into, is_local_user, speaker_json)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    for (const s of file.speakers) {
      insert.run(id, s.id, s.ordinal, s.label, s.displayName, s.origin, s.baseOrigin, s.mergedInto, s.isLocalUser ? 1 : 0, JSON.stringify(s));
    }
    this.db
      .prepare('UPDATE sessions SET speakers_revision = ?, speaker_bindings_json = ?, updated_at = ? WHERE id = ?')
      .run(file.revision, JSON.stringify(file.bindings), Date.now(), id);
  }

  private replaceNotes(id: SessionId, file: { live: MeetingNotes | null; final: MeetingNotes[]; speakersRevision?: number }): void {
    this.db.prepare('DELETE FROM notes WHERE session_id = ?').run(id);
    const insert = this.db.prepare(
      'INSERT INTO notes (session_id, kind, position, language, title, generated_at, notes_json) VALUES (?, ?, ?, ?, ?, ?, ?)',
    );
    const put = (kind: 'live' | 'final', position: number, n: MeetingNotes): void => {
      insert.run(id, kind, position, n.language, n.title, n.generatedAt, JSON.stringify(n));
    };
    if (file.live) put('live', 0, file.live);
    file.final.forEach((n, i) => put('final', i, n));
    this.db
      .prepare('UPDATE sessions SET notes_speakers_revision = ?, updated_at = ? WHERE id = ?')
      .run(file.speakersRevision ?? null, Date.now(), id);
    // Search docs: ready finals only, live drafts are not indexed.
    this.db.prepare("DELETE FROM search_docs WHERE session_id = ? AND kind = 'notes'").run(id);
    const startStmt = this.db.prepare('SELECT start_ms FROM segments WHERE session_id = ? AND id = ?');
    const startMsOf = (segmentId: string): number | null => {
      const r = startStmt.get(id, segmentId);
      return r ? Number(r.start_ms) : null;
    };
    file.final.forEach((n, i) => {
      for (const doc of notesDocs(id, i, n, startMsOf)) putSearchDoc(this.db, doc);
    });
  }

  private loadSync(id: SessionId): SessionView | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    if (!row) return null;

    const segments: TranscriptSegment[] = [];
    const translations = new Map<string, SegmentTranslation>();
    for (const t of this.db.prepare('SELECT segment_id, translation_json FROM translations WHERE session_id = ?').all(id)) {
      translations.set(str(t.segment_id), JSON.parse(str(t.translation_json)) as SegmentTranslation);
    }
    for (const s of this.db.prepare('SELECT id, segment_json FROM segments WHERE session_id = ? ORDER BY idx').all(id)) {
      const segment = JSON.parse(str(s.segment_json)) as TranscriptSegment;
      const translation = translations.get(str(s.id));
      if (translation) segment.translation = translation;
      segments.push(segment);
    }
    normalizeSegments(segments);

    let liveNotes: MeetingNotes | null = null;
    const stored: MeetingNotes[] = [];
    for (const n of this.db.prepare('SELECT kind, notes_json FROM notes WHERE session_id = ? ORDER BY kind, position').all(id)) {
      const notes = JSON.parse(str(n.notes_json)) as MeetingNotes;
      if (n.kind === 'live') liveNotes = notes;
      else stored.push(notes);
    }
    const { notes, finalNotes } = normalizeNotes(JSON.parse(str(row.notes_info_json)), stored);

    const speakerRows = this.db.prepare('SELECT speaker_json FROM speakers WHERE session_id = ? ORDER BY ordinal').all(id);
    const bindings = JSON.parse(str(row.speaker_bindings_json)) as Record<string, string>;
    const revision = Number(row.speakers_revision);
    const speakersFile =
      speakerRows.length === 0 && revision === 0 && Object.keys(bindings).length === 0
        ? null
        : { version: 1, revision, speakers: speakerRows.map((r) => JSON.parse(str(r.speaker_json))), bindings };

    const consentRow = this.db.prepare('SELECT consent_json FROM consent_records WHERE session_id = ?').get(id);

    return buildRestoredView({
      sessionId: id,
      state: str(row.state) as SessionView['state'],
      config: JSON.parse(str(row.config_json)),
      startedAt: str(row.started_at),
      endedAt: row.ended_at === null ? null : str(row.ended_at),
      endReason: row.end_reason === null ? null : str(row.end_reason),
      durationMs: Number(row.duration_ms),
      segments,
      notes,
      liveNotes,
      finalNotes,
      ownerId: row.owner_id,
      consent: consentRow ? JSON.parse(str(consentRow.consent_json)) : undefined,
      ...(row.notes_speakers_revision !== null ? { notesSpeakersRevision: Number(row.notes_speakers_revision) } : {}),
      speakersFile,
      log: this.log,
    });
  }
}

/** Error name and code only: SQLite messages can quote meeting data. */
export function errInfo(err: unknown): { errName: string; errCode?: string } {
  const e = err as { name?: unknown; code?: unknown } | null;
  return {
    errName: typeof e?.name === 'string' ? e.name : 'Error',
    ...(typeof e?.code === 'string' ? { errCode: e.code } : {}),
  };
}
