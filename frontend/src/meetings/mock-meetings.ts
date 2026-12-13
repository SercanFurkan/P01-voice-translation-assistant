/**
 * In-memory MeetingsApi for demo mode and tests. It behaves like the backend contract
 * (newest first, cursor paging, 409 for a live meeting, 403 for a wrong password) with small
 * data sets; search highlights whole words that start with a query token.
 */
import type {
  LanguageCode,
  SearchHit,
  SearchResponse,
  SessionId,
  SessionListItem,
  SessionListResponse,
  SessionTitleResponse,
} from '@p01/shared';
import { MeetingsApiError, type AccountExportDownload, type ListParams, type MeetingsApi, type SearchParams } from './meetings-api';

export interface MockSegment {
  id: string;
  startMs: number;
  text: string;
  language: LanguageCode;
}

export interface MockMeeting extends SessionListItem {
  segments?: MockSegment[];
}

export interface MockMeetingsOptions {
  meetings?: MockMeeting[];
  /** Fake latency in ms (demo mode shows the loading states). */
  delayMs?: number;
  /** Makes every list/search call fail, to show the error states in demo mode. */
  failWith?: 'network' | 'unavailable';
  /** The "current" password of the demo account. Any non-empty password works when unset. */
  password?: string;
}

const DAY = 86_400_000;

/** Fixed demo content: dates are relative to `now` so the list always looks recent. */
export function demoMeetings(now = Date.now()): MockMeeting[] {
  const at = (daysAgo: number, hour: number) => new Date(Math.floor(now / DAY) * DAY - daysAgo * DAY + hour * 3_600_000).toISOString();
  const end = (iso: string, min: number) => new Date(Date.parse(iso) + min * 60_000).toISOString();
  const base = {
    state: 'ended' as const,
    bidirectional: true,
    customTitle: false,
    notesStatus: 'ready' as const,
  };
  const a = at(0, 9);
  const b = at(1, 14);
  const c = at(3, 11);
  const d = at(8, 16);
  const e = at(21, 10);
  return [
    {
      ...base, sessionId: 'demo-1', title: 'İstanbul ofisi açılış planı', customTitle: true, startedAt: a, endedAt: end(a, 42), durationMs: 42 * 60_000,
      sourceLanguage: 'tr', targetLanguage: 'en', notesLanguages: ['tr', 'en'], segmentCount: 128, speakerNames: ['Elif Demir', 'Mark Hughes', 'Zeynep Aksoy'],
      segments: [
        { id: 'seg-000004', startMs: 95_000, language: 'tr', text: 'İstanbul ofisinin açılışını mart ayına almayı öneriyorum.' },
        { id: 'seg-000011', startMs: 412_000, language: 'tr', text: 'Kira sözleşmesi istanbul tarafında henüz imzalanmadı.' },
      ],
    },
    {
      ...base, sessionId: 'demo-2', title: 'Quarterly roadmap review', startedAt: b, endedAt: end(b, 65), durationMs: 65 * 60_000,
      sourceLanguage: 'en', targetLanguage: 'tr', notesLanguages: ['en'], segmentCount: 214, speakerNames: ['Mark Hughes', 'Elif Demir'],
      segments: [{ id: 'seg-000020', startMs: 1_204_000, language: 'en', text: 'We agreed to ship the search feature before the Istanbul offsite.' }],
    },
    {
      ...base, sessionId: 'demo-3', title: 'Tedarikçi görüşmesi', startedAt: c, endedAt: end(c, 28), durationMs: 28 * 60_000,
      sourceLanguage: 'tr', targetLanguage: 'de', bidirectional: false, notesStatus: 'pending', notesLanguages: [], segmentCount: 77, speakerNames: [],
      segments: [{ id: 'seg-000007', startMs: 180_000, language: 'tr', text: 'Teslimat tarihi için ISTANBUL deposundan onay bekliyoruz.' }],
    },
    {
      ...base, sessionId: 'demo-4', title: null, startedAt: d, endedAt: end(d, 12), durationMs: 12 * 60_000,
      sourceLanguage: 'de', targetLanguage: 'en', notesStatus: 'failed', notesLanguages: [], segmentCount: 30, speakerNames: ['Jonas Weber'],
    },
    {
      ...base, sessionId: 'demo-5', title: 'Onboarding sync', startedAt: e, endedAt: end(e, 33), durationMs: 33 * 60_000,
      sourceLanguage: 'en', targetLanguage: 'tr', notesLanguages: ['en', 'tr'], segmentCount: 91, speakerNames: ['Ayşe Kılıç'],
    },
  ];
}

/** Dotted/dotless I folding that keeps the string length (so indices stay valid). */
function foldChar(ch: string): string {
  if (ch === 'İ' || ch === 'I' || ch === 'ı') return 'i';
  return ch.toLowerCase().length === 1 ? ch.toLowerCase() : ch;
}
const fold = (text: string): string => Array.from(text, foldChar).join('');

function highlightsFor(text: string, tokens: string[]): Array<[number, number]> {
  const folded = fold(text);
  const out: Array<[number, number]> = [];
  const word = /[\p{L}\p{N}]+/gu;
  for (const m of folded.matchAll(word)) {
    if (tokens.some((t) => m[0].startsWith(t))) out.push([m.index, m.index + m[0].length]);
  }
  return out;
}

export class MockMeetingsApi implements MeetingsApi {
  private meetings: MockMeeting[];
  private readonly delayMs: number;
  private readonly password?: string;
  private readonly failWith?: 'network' | 'unavailable';

  constructor(options: MockMeetingsOptions = {}) {
    this.meetings = (options.meetings ?? demoMeetings()).slice().sort((x, y) => y.startedAt.localeCompare(x.startedAt));
    this.delayMs = options.delayMs ?? 0;
    this.password = options.password;
    this.failWith = options.failWith;
  }

  private async wait(signal?: AbortSignal): Promise<void> {
    if (this.delayMs > 0) await new Promise((r) => setTimeout(r, this.delayMs));
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
  }

  private check(): void {
    if (this.failWith === 'network') throw new MeetingsApiError({ code: 'CONNECTION_LOST', message: 'Cannot reach the server.', retryable: true }, 0);
    if (this.failWith === 'unavailable') {
      throw new MeetingsApiError({ code: 'INTERNAL_ERROR', message: 'Past meetings need STORAGE_BACKEND=db.', retryable: false }, 503);
    }
  }

  async list(params: ListParams, signal?: AbortSignal): Promise<SessionListResponse> {
    await this.wait(signal);
    this.check();
    const from = params.from ? Date.parse(params.from) : -Infinity;
    const to = params.to ? Date.parse(params.to) : Infinity;
    const all = this.meetings.filter((m) => {
      const t = Date.parse(m.startedAt);
      return t >= from && t < to && (!params.language || m.sourceLanguage === params.language || m.targetLanguage === params.language);
    });
    const start = params.cursor ? Number(params.cursor.replace('c', '')) : 0;
    const limit = params.limit ?? 20;
    const items = all.slice(start, start + limit).map(toListItem);
    return { items, nextCursor: start + limit < all.length ? `c${start + limit}` : null };
  }

  async search(params: SearchParams, signal?: AbortSignal): Promise<SearchResponse> {
    await this.wait(signal);
    this.check();
    const tokens = fold(params.q.trim()).split(/\s+/).filter(Boolean);
    const hits: SearchHit[] = [];
    for (const m of this.meetings) {
      for (const s of m.segments ?? []) {
        const highlights = highlightsFor(s.text, tokens);
        if (highlights.length === 0) continue;
        hits.push({
          sessionId: m.sessionId, sessionTitle: m.title, sessionStartedAt: m.startedAt, kind: 'segment',
          segmentId: s.id, startMs: s.startMs, language: s.language, notesField: null, snippet: s.text, highlights,
        });
      }
    }
    const start = params.cursor ? Number(params.cursor.replace('c', '')) : 0;
    const limit = params.limit ?? 20;
    return { items: hits.slice(start, start + limit), nextCursor: start + limit < hits.length ? `c${start + limit}` : null };
  }

  async rename(id: SessionId, title: string | null, signal?: AbortSignal): Promise<SessionTitleResponse> {
    await this.wait(signal);
    const m = this.find(id);
    m.title = title;
    m.customTitle = title !== null;
    return { sessionId: id, title: m.title, customTitle: m.customTitle };
  }

  async remove(id: SessionId, signal?: AbortSignal): Promise<void> {
    await this.wait(signal);
    const m = this.find(id);
    if (m.state === 'active' || m.state === 'detached' || m.state === 'ending') {
      throw new MeetingsApiError({ code: 'INVALID_STATE', message: 'End the meeting before deleting it.', retryable: false }, 409);
    }
    this.meetings = this.meetings.filter((x) => x.sessionId !== id);
  }

  async deleteAccount(password: string, signal?: AbortSignal): Promise<void> {
    await this.wait(signal);
    if (this.password !== undefined && password !== this.password) {
      throw new MeetingsApiError({ code: 'INVALID_CREDENTIALS', message: 'Password is incorrect.', retryable: false }, 403);
    }
    this.meetings = [];
  }

  async exportAccount(signal?: AbortSignal): Promise<AccountExportDownload> {
    await this.wait(signal);
    const file = { schemaVersion: 1, exportedAt: new Date().toISOString(), sessions: this.meetings.map(toListItem) };
    return { blob: new Blob([JSON.stringify(file)], { type: 'application/json' }), filename: `minuvo-export-${new Date().toISOString().slice(0, 10)}.json` };
  }

  private find(id: SessionId): MockMeeting {
    const m = this.meetings.find((x) => x.sessionId === id);
    if (!m) throw new MeetingsApiError({ code: 'NOT_FOUND', message: 'Session not found.', retryable: false }, 404);
    return m;
  }
}

function toListItem({ segments: _segments, ...item }: MockMeeting): SessionListItem {
  return { ...item };
}

/**
 * Demo mode only: `?demo-meetings=empty|error|unavailable|many` picks what the fake API serves,
 * so every state of the screens can be shown without a backend. Anything else gives the normal set.
 */
export function demoMeetingsApi(search: string): MockMeetingsApi {
  const mode = new URLSearchParams(search).get('demo-meetings');
  const base = { delayMs: 250 };
  if (mode === 'empty') return new MockMeetingsApi({ ...base, meetings: [] });
  if (mode === 'error') return new MockMeetingsApi({ ...base, failWith: 'network' });
  if (mode === 'unavailable') return new MockMeetingsApi({ ...base, failWith: 'unavailable' });
  return new MockMeetingsApi({ ...base, meetings: demoMeetingSet(search) });
}

/** The meetings `demoMeetingsApi(search)` lists, so the demo session routes can open every one of them. */
export function demoMeetingSet(search: string): MockMeeting[] {
  const seed = demoMeetings();
  if (new URLSearchParams(search).get('demo-meetings') !== 'many') return seed;
  return Array.from({ length: 45 }, (_, i) => ({ ...seed[i % seed.length]!, sessionId: `demo-many-${i}`, startedAt: new Date(Date.parse(seed[0]!.startedAt) - i * 86_400_000).toISOString() }));
}
