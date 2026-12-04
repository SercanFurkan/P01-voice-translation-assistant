import { createHash } from 'node:crypto';
import type { SessionView } from '../session/view';
import type { SpeakerDirectory } from './doc-model';

/** Short hash of everything that changes the exported notes (no `version` field exists on the notes). */
export function notesVersion(view: SessionView): string {
  const parts = {
    finals: view.finalNotes.map((n) => [n.language, n.generatedAt, n.model]),
    draft: view.liveNotes?.generatedAt ?? null,
    statuses: view.notes.variants.map((v) => `${v.language}:${v.status}`),
    segments: view.segments.length,
  };
  return createHash('sha1').update(JSON.stringify(parts)).digest('hex').slice(0, 12);
}

/** The session's `speakersRevision` (via `exportSpeakerDirectory`), or 0 without speakers; a rename or merge bumps it. */
export function speakersVersion(speakers: SpeakerDirectory | null): number {
  return speakers?.version ?? 0;
}

export interface CacheKeyParts {
  sessionId: string;
  format: string;
  lang: string;
  /** Canonical sorted include list. */
  include: readonly string[];
  preset: string | null;
  notesVersion: string;
  speakersVersion: number;
}

export const cacheKey = (k: CacheKeyParts): string =>
  [k.sessionId, k.format, k.lang, k.include.join(','), k.preset ?? '-', k.notesVersion, k.speakersVersion].join('|');

interface Entry {
  sessionId: string;
  notesVersion: string;
  speakersVersion: number;
  body: Buffer;
}

/** In-memory LRU bounded by entry count and total bytes. */
export class ExportCache {
  private readonly map = new Map<string, Entry>();
  private bytes = 0;

  constructor(
    private readonly maxEntries = 32,
    private readonly maxBytes = 64 * 1024 * 1024,
  ) {}

  get size(): number {
    return this.map.size;
  }

  get(key: string): Buffer | null {
    const e = this.map.get(key);
    if (!e) return null;
    this.map.delete(key);
    this.map.set(key, e); // most recently used goes last
    return e.body;
  }

  set(key: string, parts: CacheKeyParts, body: Buffer): void {
    if (body.length > this.maxBytes) return;
    this.delete(key);
    this.map.set(key, { sessionId: parts.sessionId, notesVersion: parts.notesVersion, speakersVersion: parts.speakersVersion, body });
    this.bytes += body.length;
    while (this.map.size > this.maxEntries || this.bytes > this.maxBytes) {
      const oldest = this.map.keys().next().value as string;
      this.delete(oldest);
    }
  }

  /** Drops the session's entries whose versions differ from the current ones. */
  evictStale(sessionId: string, notesVer: string, speakersVer: number): void {
    for (const [key, e] of [...this.map]) {
      if (e.sessionId === sessionId && (e.notesVersion !== notesVer || e.speakersVersion !== speakersVer)) this.delete(key);
    }
  }

  /** Drops every entry of the session (the meeting was deleted). */
  evictSession(sessionId: string): void {
    for (const [key, e] of [...this.map]) if (e.sessionId === sessionId) this.delete(key);
  }

  private delete(key: string): void {
    const e = this.map.get(key);
    if (!e) return;
    this.bytes -= e.body.length;
    this.map.delete(key);
  }
}
