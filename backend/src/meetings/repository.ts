import type {
  IsoDateString, LanguageCode, SearchHitKind, SearchNotesField, SegmentId, SessionId, SessionListItem, SessionState,
} from '@p01/shared';

/** Who is asking. Mirrors canAccessSession (§14.4). */
export interface OwnerScope {
  /** Caller's account id; null = anonymous caller (possible only with AUTH_REQUIRED=false). */
  userId: string | null;
  /** Also include sessions without an owner. Routes pass `!config.authRequired`. */
  includeOwnerless: boolean;
}

export interface ListCursor { startedAtMs: number; sessionId: SessionId }
export interface SearchCursor { startedAtMs: number; sessionId: SessionId; ord: number; docId: number }

export interface SessionListQuery {
  scope: OwnerScope;
  /** 1..100, validated by the route. */
  limit: number;
  /** Return items strictly after this position (order: started_at_ms DESC, id DESC). */
  after: ListCursor | null;
  /** started_at_ms >= fromMs. */
  fromMs: number | null;
  /** started_at_ms < toMs. */
  toMs: number | null;
  /** Sessions whose source OR target language equals it. */
  language: LanguageCode | null;
  /** SessionManager.loadedIds(): sessions held in memory. Any other session is reported like a load would (§20.5:
   *  a stored live state becomes "failed", a stored "pending" primary notes status becomes "failed"). */
  loadedIds: ReadonlySet<SessionId>;
}
export interface SessionListPage { items: SessionListItem[]; next: ListCursor | null }

export interface SearchQuery {
  scope: OwnerScope;
  /** From searchTokens(q): 1..8 folded tokens, letters/digits only, each >= 2 chars. Prefix terms, all must match. */
  tokens: readonly string[];
  /** 1..50, validated by the route. */
  limit: number;
  /** Order: started_at_ms DESC, session id DESC, ord ASC, doc id ASC. */
  after: SearchCursor | null;
}
export interface SearchRow {
  sessionId: SessionId;
  sessionTitle: string | null;
  sessionStartedAt: IsoDateString;
  kind: SearchHitKind;
  segmentId: SegmentId | null;
  startMs: number | null;
  language: LanguageCode | null;
  notesField: SearchNotesField | null;
  /** Original text of the matched document; the route cuts the snippet and computes highlights (§20.10). */
  text: string;
}
export interface SearchPage { rows: SearchRow[]; next: SearchCursor | null }

export interface SessionMeta {
  sessionId: SessionId;
  ownerId: string | null;
  /** Stored state (a session that died with the server still reads "active" here). */
  storedState: SessionState;
  startedAtMs: number;
  endedAtMs: number | null;
  /** Display title (§20.8) and whether it is the user's. */
  title: string | null;
  customTitle: boolean;
}

/** Position in the retention order: COALESCE(ended_at_ms, started_at_ms) and the session id. */
export interface ExpiredCursor { endedOrStartedMs: number; sessionId: SessionId }

export interface MeetingRepository {
  listSessions(query: SessionListQuery): SessionListPage;
  search(query: SearchQuery): SearchPage;
  getMeta(sessionId: SessionId): SessionMeta | null;
  /** Sets (string, already validated) or clears (null) the user title and its search doc. Null if the session is unknown. */
  setTitle(sessionId: SessionId, title: string | null): SessionMeta | null;
  /** Deletes every meeting row of the session (segments, translations, notes, speakers, consent, search docs, session)
   *  in ONE transaction. Never touches files or non-meeting tables. False if unknown; safe to repeat. */
  deleteSession(sessionId: SessionId): boolean;
  /** Every session owned by the account, any state, oldest first. */
  sessionIdsOwnedBy(userId: string): SessionId[];
  /** Up to `limit` sessions with COALESCE(ended_at_ms, started_at_ms) < cutoffMs, oldest first (then id), any owner and
   *  state. With `after`, only sessions strictly after that (COALESCE(ended_at_ms, started_at_ms), id) position, so a
   *  caller can page past meetings it cannot delete. */
  expiredSessionIds(cutoffMs: number, limit: number, after?: ExpiredCursor | null): SessionId[];
}
