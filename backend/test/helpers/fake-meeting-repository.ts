import type { LanguageCode, SearchHitKind, SearchNotesField, SessionId, SessionListItem, SessionState } from '@p01/shared';
import { foldForSearch } from '../../src/meetings/search-text';
import type {
  ExpiredCursor, MeetingRepository, OwnerScope, SearchCursor, SearchPage, SearchQuery, SearchRow, SessionListPage, SessionListQuery,
  SessionMeta,
} from '../../src/meetings/repository';

export interface FakeDoc {
  kind: SearchHitKind;
  text: string;
  segmentId?: string | null;
  startMs?: number | null;
  language?: LanguageCode | null;
  notesField?: SearchNotesField | null;
  /** Position inside the session (title -2, notes -1, segment 2*idx, translation 2*idx+1). Default: insertion order. */
  ord?: number;
}

export interface FakeMeeting {
  sessionId: SessionId;
  ownerId?: string | null;
  state?: SessionState;
  startedAtMs: number;
  endedAtMs?: number | null;
  sourceLanguage?: LanguageCode;
  targetLanguage?: LanguageCode;
  /** Title from the notes (display title when no user title). */
  notesTitle?: string | null;
  userTitle?: string | null;
  segmentCount?: number;
  speakerNames?: string[];
  docs?: FakeDoc[];
}

interface Stored extends Required<Omit<FakeMeeting, 'docs'>> {
  docs: Array<Required<FakeDoc> & { id: number }>;
}

const WORD_RE = /[\p{L}\p{N}]+/gu;

/** In-memory MeetingRepository for route and service tests (api-owned). Mirrors the contract of §20.6. */
export class FakeMeetingRepository implements MeetingRepository {
  private readonly sessions = new Map<SessionId, Stored>();
  private nextDocId = 1;
  /** Calls, for assertions. */
  readonly calls: string[] = [];
  /** Make deleteSession throw once (failure injection). */
  failDeleteOnce = false;

  add(m: FakeMeeting): this {
    const stored: Stored = {
      sessionId: m.sessionId,
      ownerId: m.ownerId ?? null,
      state: m.state ?? 'ended',
      startedAtMs: m.startedAtMs,
      endedAtMs: m.endedAtMs === undefined ? m.startedAtMs + 60_000 : m.endedAtMs,
      sourceLanguage: m.sourceLanguage ?? 'tr',
      targetLanguage: m.targetLanguage ?? 'en',
      notesTitle: m.notesTitle ?? null,
      userTitle: m.userTitle ?? null,
      segmentCount: m.segmentCount ?? 0,
      speakerNames: m.speakerNames ?? [],
      docs: [],
    };
    this.sessions.set(m.sessionId, stored);
    (m.docs ?? []).forEach((d, i) =>
      stored.docs.push({
        kind: d.kind,
        text: d.text,
        segmentId: d.segmentId ?? null,
        startMs: d.startMs ?? null,
        language: d.language ?? null,
        notesField: d.notesField ?? null,
        ord: d.ord ?? i,
        id: this.nextDocId++,
      }),
    );
    return this;
  }

  has(sessionId: SessionId): boolean {
    return this.sessions.has(sessionId);
  }

  private inScope(s: Stored, scope: OwnerScope): boolean {
    if (s.ownerId === null) return scope.includeOwnerless;
    return scope.userId !== null && s.ownerId === scope.userId;
  }

  private title(s: Stored): string | null {
    return s.userTitle ?? s.notesTitle;
  }

  private ordered(): Stored[] {
    return [...this.sessions.values()].sort((a, b) => b.startedAtMs - a.startedAtMs || (a.sessionId < b.sessionId ? 1 : -1));
  }

  listSessions(q: SessionListQuery): SessionListPage {
    this.calls.push('listSessions');
    const rows = this.ordered().filter((s) => {
      if (!this.inScope(s, q.scope)) return false;
      if (q.after && !(s.startedAtMs < q.after.startedAtMs || (s.startedAtMs === q.after.startedAtMs && s.sessionId < q.after.sessionId))) return false;
      if (q.fromMs !== null && s.startedAtMs < q.fromMs) return false;
      if (q.toMs !== null && s.startedAtMs >= q.toMs) return false;
      if (q.language !== null && s.sourceLanguage !== q.language && s.targetLanguage !== q.language) return false;
      return true;
    });
    const page = rows.slice(0, q.limit);
    const items = page.map((s) => this.item(s, q.loadedIds));
    const last = page[page.length - 1];
    return { items, next: rows.length > q.limit && last ? { startedAtMs: last.startedAtMs, sessionId: last.sessionId } : null };
  }

  private item(s: Stored, loaded: ReadonlySet<SessionId>): SessionListItem {
    const live = s.state === 'active' || s.state === 'detached' || s.state === 'ending';
    return {
      sessionId: s.sessionId,
      title: this.title(s),
      customTitle: s.userTitle !== null,
      state: live && !loaded.has(s.sessionId) ? 'failed' : s.state,
      startedAt: new Date(s.startedAtMs).toISOString(),
      endedAt: s.endedAtMs === null ? null : new Date(s.endedAtMs).toISOString(),
      durationMs: s.endedAtMs === null ? 0 : s.endedAtMs - s.startedAtMs,
      sourceLanguage: s.sourceLanguage,
      targetLanguage: s.targetLanguage,
      bidirectional: false,
      notesLanguages: [s.targetLanguage],
      segmentCount: s.segmentCount,
      notesStatus: 'ready',
      speakerNames: s.speakerNames,
    };
  }

  search(q: SearchQuery): SearchPage {
    this.calls.push('search');
    const flat: Array<{ s: Stored; d: Stored['docs'][number] }> = [];
    for (const s of this.ordered()) {
      if (!this.inScope(s, q.scope)) continue;
      const docs = [...s.docs];
      if (s.userTitle !== null) docs.push({ kind: 'title', text: s.userTitle, segmentId: null, startMs: null, language: null, notesField: null, ord: -2, id: 0 });
      docs.sort((a, b) => a.ord - b.ord || a.id - b.id);
      for (const d of docs) {
        const words = [...foldForSearch(d.text).matchAll(WORD_RE)].map((m) => m[0]);
        if (q.tokens.every((t) => words.some((w) => w.startsWith(t)))) flat.push({ s, d });
      }
    }
    const after: SearchCursor | null = q.after;
    const rest = after
      ? flat.filter(({ s, d }) => {
          if (s.startedAtMs !== after.startedAtMs) return s.startedAtMs < after.startedAtMs;
          if (s.sessionId !== after.sessionId) return s.sessionId < after.sessionId;
          return d.ord !== after.ord ? d.ord > after.ord : d.id > after.docId;
        })
      : flat;
    const page = rest.slice(0, q.limit);
    const rows: SearchRow[] = page.map(({ s, d }) => ({
      sessionId: s.sessionId,
      sessionTitle: this.title(s),
      sessionStartedAt: new Date(s.startedAtMs).toISOString(),
      kind: d.kind,
      segmentId: d.segmentId,
      startMs: d.startMs,
      language: d.language,
      notesField: d.notesField,
      text: d.text,
    }));
    const last = page[page.length - 1];
    return {
      rows,
      next: rest.length > q.limit && last ? { startedAtMs: last.s.startedAtMs, sessionId: last.s.sessionId, ord: last.d.ord, docId: last.d.id } : null,
    };
  }

  getMeta(sessionId: SessionId): SessionMeta | null {
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    return {
      sessionId,
      ownerId: s.ownerId,
      storedState: s.state,
      startedAtMs: s.startedAtMs,
      endedAtMs: s.endedAtMs,
      title: this.title(s),
      customTitle: s.userTitle !== null,
    };
  }

  setTitle(sessionId: SessionId, title: string | null): SessionMeta | null {
    this.calls.push('setTitle');
    const s = this.sessions.get(sessionId);
    if (!s) return null;
    s.userTitle = title;
    return this.getMeta(sessionId);
  }

  deleteSession(sessionId: SessionId): boolean {
    this.calls.push('deleteSession');
    if (this.failDeleteOnce) {
      this.failDeleteOnce = false;
      throw new Error('injected delete failure');
    }
    return this.sessions.delete(sessionId);
  }

  sessionIdsOwnedBy(userId: string): SessionId[] {
    return [...this.sessions.values()].filter((s) => s.ownerId === userId).sort((a, b) => a.startedAtMs - b.startedAtMs).map((s) => s.sessionId);
  }

  expiredSessionIds(cutoffMs: number, limit: number, after: ExpiredCursor | null = null): SessionId[] {
    const age = (s: Stored) => s.endedAtMs ?? s.startedAtMs;
    return [...this.sessions.values()]
      .filter((s) => age(s) < cutoffMs)
      .filter((s) => !after || age(s) > after.endedOrStartedMs || (age(s) === after.endedOrStartedMs && s.sessionId > after.sessionId))
      .sort((a, b) => age(a) - age(b) || (a.sessionId < b.sessionId ? -1 : 1))
      .slice(0, limit)
      .map((s) => s.sessionId);
  }
}
