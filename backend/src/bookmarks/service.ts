import { randomUUID } from 'node:crypto';
import {
  BOOKMARK_CLIENT_ID_PATTERN,
  BOOKMARK_LINK_WINDOW_MS,
  BOOKMARK_MIN_INTERVAL_MS,
  MAX_BOOKMARKS_PER_SESSION,
  MAX_BOOKMARK_NOTE_LENGTH,
  type Bookmark,
  type TranscriptSegment,
} from '@p01/shared';
import { normalizeLine } from '../meetings/line-text';
import type { BookmarkRepository } from './repository';

/*
 * Bookmark rules (ARCHITECTURE §22.4), shared by the WebSocket message `moment.mark` and the REST routes. The service
 * never logs; notes are user content. Callers pass the timeline of the meeting: its final segments and the largest
 * allowed `atMs` (audio received so far while it runs, the duration once it is over).
 */

export interface Timeline {
  segments: readonly TranscriptSegment[];
  /** Largest allowed `atMs`. */
  limitMs: number;
}

export type BookmarkFailure =
  | { ok: false; code: 'INVALID_MESSAGE'; message: string }
  | { ok: false; code: 'RATE_LIMITED'; message: string; retryable: boolean }
  | { ok: false; code: 'NOT_FOUND'; message: string };

export type BookmarkSuccess = { ok: true; bookmark: Bookmark; created: boolean };
export type BookmarkResult = BookmarkSuccess | BookmarkFailure;

export type NoteResult = { ok: true; value: string | null } | { ok: false; message: string };

/** `note`: absent, null or blank = none; otherwise one line of 1 to 200 characters (control and bidi characters rejected). */
export function parseBookmarkNote(value: unknown): NoteResult {
  if (value === undefined || value === null) return { ok: true, value: null };
  if (typeof value !== 'string') return { ok: false, message: 'note must be a string or null.' };
  if (value.trim() === '') return { ok: true, value: null };
  const line = normalizeLine(value, 'note', 1, MAX_BOOKMARK_NOTE_LENGTH);
  return line.ok ? { ok: true, value: line.value } : { ok: false, message: line.message };
}

export const isBookmarkClientId = (value: unknown): value is string => typeof value === 'string' && BOOKMARK_CLIENT_ID_PATTERN.test(value);

export const isBookmarkTime = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0;

/** Ids of the final segments overlapping [atMs - 10 s, atMs + 10 s], transcript order. */
export function linkSegments(atMs: number, segments: readonly TranscriptSegment[]): string[] {
  const from = atMs - BOOKMARK_LINK_WINDOW_MS;
  const to = atMs + BOOKMARK_LINK_WINDOW_MS;
  return segments.filter((s) => s.startMs <= to && s.endMs >= from).map((s) => s.id);
}

const invalid = (message: string): BookmarkFailure => ({ ok: false, code: 'INVALID_MESSAGE', message });

export class BookmarkService {
  constructor(
    readonly repository: BookmarkRepository,
    private readonly now: () => number = Date.now,
    private readonly newId: () => string = randomUUID,
  ) {}

  list(sessionId: string): Bookmark[] {
    return this.repository.list(sessionId);
  }

  get(sessionId: string, id: string): Bookmark | null {
    return this.repository.get(sessionId, id);
  }

  /**
   * Creates a bookmark, or returns the stored one for a repeated `clientId` (nothing is counted or limited then).
   * `atMs` must be checked against the timeline here; the caller has already applied the default.
   */
  create(sessionId: string, timeline: Timeline, input: { clientId: string; atMs: number; note: string | null }): BookmarkResult {
    const existing = this.repository.getByClientId(sessionId, input.clientId);
    if (existing) return { ok: true, bookmark: existing, created: false };
    if (input.atMs > timeline.limitMs) return invalid('atMs is later than the meeting.');
    if (this.repository.count(sessionId) >= MAX_BOOKMARKS_PER_SESSION) {
      return { ok: false, code: 'RATE_LIMITED', message: `A meeting can have at most ${MAX_BOOKMARKS_PER_SESSION} bookmarks.`, retryable: false };
    }
    const nowMs = this.now();
    const newest = this.repository.newestCreatedAtMs(sessionId);
    if (newest !== null && nowMs - newest < BOOKMARK_MIN_INTERVAL_MS) {
      return { ok: false, code: 'RATE_LIMITED', message: 'Bookmarks can be added once per second.', retryable: true };
    }
    const bookmark: Bookmark = {
      id: this.newId(),
      sessionId,
      clientId: input.clientId,
      atMs: input.atMs,
      note: input.note,
      segmentIds: linkSegments(input.atMs, timeline.segments),
      createdAt: new Date(nowMs).toISOString(),
    };
    this.repository.insert(bookmark);
    return { ok: true, bookmark, created: true };
  }

  /** Changes the note and/or the time. A new time links the segments again. */
  update(sessionId: string, id: string, timeline: Timeline, patch: { note?: string | null; atMs?: number }): BookmarkResult {
    const current = this.repository.get(sessionId, id);
    if (!current) return { ok: false, code: 'NOT_FOUND', message: 'Bookmark not found.' };
    if (patch.atMs !== undefined && patch.atMs > timeline.limitMs) return invalid('atMs is later than the meeting.');
    const next: Bookmark = {
      ...current,
      ...(patch.note !== undefined ? { note: patch.note } : {}),
      ...(patch.atMs !== undefined ? { atMs: patch.atMs, segmentIds: linkSegments(patch.atMs, timeline.segments) } : {}),
    };
    this.repository.update(next);
    return { ok: true, bookmark: next, created: false };
  }

  delete(sessionId: string, id: string): boolean {
    return this.repository.delete(sessionId, id);
  }

  /** A final segment arrived: the bookmarks near it get it linked. Returns the bookmarks that changed. */
  linkLate(sessionId: string, segment: TranscriptSegment): Bookmark[] {
    const changed: Bookmark[] = [];
    for (const b of this.repository.list(sessionId)) {
      if (b.segmentIds.includes(segment.id)) continue;
      if (linkSegments(b.atMs, [segment]).length === 0) continue;
      const next = { ...b, segmentIds: [...b.segmentIds, segment.id] };
      this.repository.update(next);
      changed.push(next);
    }
    return changed;
  }

  deleteSession(sessionId: string): number {
    return this.repository.deleteSession(sessionId);
  }
}
