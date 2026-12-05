import type {
  ConsentRecord,
  MeetingNotes,
  SegmentTranslation,
  SessionId,
  TranscriptSegment,
} from '@p01/shared';
import type { Database } from '../db/database';
import { notesDocs, putSearchDoc, removeSearchDoc, replaceSearchDocs } from '../db/search-docs';
import { withTransaction } from '../db/tx';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import type { SpeakersFile } from '../speakers/registry';
import { buildRestoredView, normalizeNotes, normalizeSegments } from './restore';
import { isValidSessionId, type SessionStore, type StoreHooks } from './session-store';

// ---------------------------------------------------------------------------------------------------------------
// Types and error helpers (errInfo is also used by sqlite-repository.ts and the importer)
// ---------------------------------------------------------------------------------------------------------------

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
 * has no row (deleted) are no-ops. The row is created by `init`, or recreated from the remembered `init` view when
 * that call failed (any later write retries it); {@link forget} drops that memory.
 */
export class DbSessionStore implements SessionStore {
  private readonly dirty = new Set<SessionId>();
  /** Sessions whose `init` failed (view kept): every later write first tries to create the row from this view. */
  private readonly initFailed = new Map<SessionId, SessionView>();
  /** Sessions with a failure already reported (error log + hook); further failures are logged at debug until a write succeeds. */
  private readonly failureReported = new Set<SessionId>();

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

  forget(id: SessionId): void {
    this.initFailed.delete(id);
    this.failureReported.delete(id);
    this.dirty.delete(id);
  }

  async flush(_id: SessionId): Promise<void> {
    void _id;
  }

  init(view: SessionView): Promise<boolean> {
    return this.run(
      view.sessionId,
      'init',
      () => {
        this.upsertSession(view, null);
        this.putConsent(view.sessionId, view.consent ?? null);
      },
      view,
    );
  }

  writeRecord(view: SessionView): Promise<boolean> {
    return this.run(
      view.sessionId,
      'recover',
      () => {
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
      },
      view,
    );
  }

  appendSegment(id: SessionId, segment: TranscriptSegment): Promise<boolean> {
    return this.run(id, 'write', () => this.putSegment(id, segment));
  }

  appendTranslation(id: SessionId, segmentId: string, translation: SegmentTranslation): Promise<boolean> {
    return this.run(id, 'write', () => this.putTranslation(id, segmentId, translation));
  }

  appendExtraTranslation(id: SessionId, segmentId: string, translation: SegmentTranslation): Promise<boolean> {
    return this.run(id, 'write', () => this.putExtraTranslation(id, segmentId, translation));
  }

  rewriteSegments(id: SessionId, segments: readonly TranscriptSegment[]): Promise<boolean> {
    return this.run(id, 'recover', () => {
      // Replace in place: ids of unchanged segments and their docs survive, only leftovers go.
      const keep = new Set(segments.map((x) => x.id));
      for (const r of this.db.prepare('SELECT id FROM segments WHERE session_id = ?').all(id)) {
        const sid = str(r.id);
        if (keep.has(sid)) continue;
        this.db.prepare('DELETE FROM segments WHERE session_id = ? AND id = ?').run(id, sid);
        removeSearchDoc(this.db, id, 'segment', sid);
        removeSearchDoc(this.db, id, 'translation', sid);
      }
      for (const seg of segments) this.putSegment(id, seg, true);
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
    return this.run(id, 'write', () => this.replaceSpeakers(id, file));
  }

  writeNotes(
    id: SessionId,
    file: { live: MeetingNotes | null; final: MeetingNotes[]; speakersRevision?: number },
    _markdown: string | null = null,
  ): Promise<boolean> {
    void _markdown;
    return this.run(id, 'write', () => this.replaceNotes(id, file));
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

  private run(id: SessionId, mode: 'init' | 'recover' | 'write', op: () => void, view?: SessionView): Promise<boolean> {
    let recovered = false;
    try {
      withTransaction(this.db, () => {
        if (mode !== 'init' && !this.exists(id)) {
          const pending = this.initFailed.get(id);
          if (!pending) {
            // Deleted meeting: a late write is a no-op and must not leave the session dirty.
            this.log.debug('storage write skipped: session is gone', { sessionId: id });
            this.dirty.delete(id);
            return;
          }
          // Every write (not only writeRecord/rewriteSegments) retries the row from the init view first.
          const base = view ?? pending;
          this.upsertSession(base, null);
          this.putConsent(id, base.consent ?? null);
          recovered = true;
        }
        op();
      });
      if (mode === 'init' || recovered) this.initFailed.delete(id);
      this.failureReported.delete(id);
      return Promise.resolve(true);
    } catch (err) {
      this.dirty.add(id);
      if (mode === 'init' && view) this.initFailed.set(id, view);
      if (this.failureReported.has(id)) {
        // Not a flood: the first failure of an outage was reported (log + client warning), the rest is debug.
        this.log.debug('storage write failed again', { sessionId: id, ...errInfo(err) });
        return Promise.resolve(false);
      }
      this.failureReported.add(id);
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
        view.ownerId || null,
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
  private putSegment(id: SessionId, segment: TranscriptSegment, replace = false): void {
    const { translation, ...rest } = segment as TranscriptSegment & { translation?: SegmentTranslation | null };
    // A null translation stays in the json (lossless round trip); a real one lives in `translations`.
    const incoming: Record<string, unknown> = { ...rest, ...(translation === null ? { translation: null } : {}) };
    const existing = this.db.prepare('SELECT segment_json FROM segments WHERE session_id = ? AND id = ?').get(id, segment.id);
    const merged = existing && !replace ? { ...(JSON.parse(str(existing.segment_json)) as object), ...incoming } : incoming;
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
    // Extra target languages (§22.1): the rows follow the segment's current list.
    if (replace) this.db.prepare('DELETE FROM extra_translations WHERE session_id = ? AND segment_id = ?').run(id, m.id);
    for (const extra of m.extraTranslations ?? []) this.putExtraTranslation(id, m.id, extra);
    if (translation === null || (replace && translation === undefined)) {
      this.db.prepare('DELETE FROM translations WHERE session_id = ? AND segment_id = ?').run(id, m.id);
      this.syncTranslationDoc(id, m.id);
    } else if (translation !== undefined) this.putTranslation(id, m.id, translation);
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

  private putExtraTranslation(id: SessionId, segmentId: string, t: SegmentTranslation): void {
    const seg = this.db.prepare('SELECT 1 AS x FROM segments WHERE session_id = ? AND id = ?').get(id, segmentId);
    if (!seg) return; // unknown segment: ignored, like the file store
    this.db
      .prepare(
        `INSERT INTO extra_translations (session_id, segment_id, language, status, translation_json) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT (session_id, segment_id, language) DO UPDATE SET status = excluded.status,
           translation_json = excluded.translation_json`,
      )
      .run(id, segmentId, t.language, t.status, JSON.stringify(t));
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
    const startStmt = this.db.prepare('SELECT start_ms FROM segments WHERE session_id = ? AND id = ?');
    const startMsOf = (segmentId: string): number | null => {
      const r = startStmt.get(id, segmentId);
      return r ? Number(r.start_ms) : null;
    };
    replaceSearchDocs(this.db, id, 'notes', file.final.flatMap((n, i) => notesDocs(id, i, n, startMsOf)));
  }

  private loadSync(id: SessionId): SessionView | null {
    const row = this.db.prepare('SELECT * FROM sessions WHERE id = ?').get(id) as Row | undefined;
    if (!row) return null;

    const segments: TranscriptSegment[] = [];
    const translations = new Map<string, SegmentTranslation>();
    for (const t of this.db.prepare('SELECT segment_id, translation_json FROM translations WHERE session_id = ?').all(id)) {
      translations.set(str(t.segment_id), JSON.parse(str(t.translation_json)) as SegmentTranslation);
    }
    const extras = new Map<string, SegmentTranslation[]>();
    for (const t of this.db.prepare('SELECT segment_id, translation_json FROM extra_translations WHERE session_id = ?').all(id)) {
      const list = extras.get(str(t.segment_id)) ?? [];
      list.push(JSON.parse(str(t.translation_json)) as SegmentTranslation);
      extras.set(str(t.segment_id), list);
    }
    const extraOrder = (JSON.parse(str(row.config_json)) as { extraTargetLanguages?: string[] }).extraTargetLanguages ?? [];
    for (const s of this.db.prepare('SELECT id, segment_json FROM segments WHERE session_id = ? ORDER BY idx').all(id)) {
      const segment = JSON.parse(str(s.segment_json)) as TranscriptSegment;
      const translation = translations.get(str(s.id));
      if (translation) segment.translation = translation;
      const stored = extras.get(str(s.id));
      if (stored) {
        const byLanguage = new Map((segment.extraTranslations ?? []).map((t) => [t.language, t] as const));
        for (const t of stored) byLanguage.set(t.language, t);
        segment.extraTranslations = [...byLanguage.values()].sort((a, b) => extraOrder.indexOf(a.language) - extraOrder.indexOf(b.language));
      }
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
