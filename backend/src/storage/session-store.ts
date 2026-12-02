import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ConsentRecord,
  MeetingNotes,
  NotesInfo,
  SegmentTranslation,
  SessionConfig,
  SessionId,
  SessionState,
  TranscriptSegment,
} from '@p01/shared';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import { SpeakerRegistry, type SpeakersFile } from '../speakers/registry';
import {
  INTERRUPTED_NOTES_ERROR,
  convertLegacySession,
  isValidLegacySummary,
  type LegacyConfig,
  type LegacyRecordFields,
  type LegacySummary,
} from './legacy';

/** Format of `session.json`. The resume token is deliberately never stored. */
export interface SessionRecord {
  version: 2;
  sessionId: SessionId;
  state: SessionState;
  config: SessionConfig;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  segmentCount: number;
  durationMs: number;
  notes: NotesInfo;
  /** Owner user id (ARCHITECTURE §14.4). Absent in anonymous and pre-account sessions. */
  ownerId?: string;
  /** Recording consent record (§16). Absent when none was given. */
  consent?: ConsentRecord;
}

/** Format of `notes.json` (ARCHITECTURE §12.7). */
export interface NotesFile {
  version: 1;
  live: MeetingNotes | null;
  final: MeetingNotes[];
  /** Speakers revision the final notes were generated from; absent in older folders. */
  speakersRevision?: number;
}

type SegmentEvent = { kind: 'segment' } & TranscriptSegment;
type TranslationEvent = { kind: 'translation'; segmentId: string } & SegmentTranslation;

const ID_RE = /^[A-Za-z0-9-]{8,64}$/;

export function isValidSessionId(id: string): boolean {
  return ID_RE.test(id);
}

export interface StoreHooks {
  /** Called once per failed write (after logging). Used to warn the client with STORAGE_FAILED. */
  onWriteError?: (sessionId: SessionId, error: unknown) => void;
}

/**
 * Local-file persistence under `<dataDir>/sessions/<id>/` (ARCHITECTURE §9.4).
 *
 * Writes for one session are serialized, so `segments.jsonl` keeps event order. Write methods never reject:
 * they resolve `false` on failure, log it, mark the session as dirty and call `onWriteError`. A dirty session is
 * repaired at the end with {@link rewriteSegments}.
 */
export class SessionStore {
  private readonly chains = new Map<SessionId, Promise<unknown>>();
  private readonly dirty = new Set<SessionId>();

  constructor(
    readonly dataDir: string,
    private readonly log: Logger,
    private readonly hooks: StoreHooks = {},
  ) {}

  sessionDir(id: SessionId): string {
    if (!isValidSessionId(id)) throw new Error('invalid session id');
    return join(this.dataDir, 'sessions', id);
  }

  /** True if an earlier write for this session failed (call {@link rewriteSegments} to repair). */
  isDirty(id: SessionId): boolean {
    return this.dirty.has(id);
  }

  clearDirty(id: SessionId): void {
    this.dirty.delete(id);
  }

  /** Resolves when all writes queued so far for the session are done. */
  async flush(id: SessionId): Promise<void> {
    await this.chains.get(id);
  }

  async init(view: SessionView): Promise<boolean> {
    return this.enqueue(view.sessionId, async () => {
      await mkdir(this.sessionDir(view.sessionId), { recursive: true });
      await this.writeAtomic(join(this.sessionDir(view.sessionId), 'session.json'), JSON.stringify(toRecord(view), null, 2));
    });
  }

  writeRecord(view: SessionView): Promise<boolean> {
    return this.enqueue(view.sessionId, async () => {
      await mkdir(this.sessionDir(view.sessionId), { recursive: true });
      await this.writeAtomic(join(this.sessionDir(view.sessionId), 'session.json'), JSON.stringify(toRecord(view), null, 2));
    });
  }

  appendSegment(id: SessionId, segment: TranscriptSegment): Promise<boolean> {
    const event: SegmentEvent = { kind: 'segment', ...segment };
    return this.appendLine(id, event);
  }

  appendTranslation(id: SessionId, segmentId: string, translation: SegmentTranslation): Promise<boolean> {
    const event: TranslationEvent = { kind: 'translation', segmentId, ...translation };
    return this.appendLine(id, event);
  }

  /** Replace segments.jsonl with the given segments (current translation state folded in). */
  rewriteSegments(id: SessionId, segments: readonly TranscriptSegment[]): Promise<boolean> {
    return this.enqueue(id, async () => {
      await mkdir(this.sessionDir(id), { recursive: true });
      const lines = segments.map((s) => JSON.stringify({ kind: 'segment', ...s } satisfies SegmentEvent));
      await this.writeAtomic(join(this.sessionDir(id), 'segments.jsonl'), lines.length ? lines.join('\n') + '\n' : '');
      this.dirty.delete(id);
    });
  }

  writeTranscripts(id: SessionId, markdown: string, text: string): Promise<boolean> {
    return this.enqueue(id, async () => {
      const dir = this.sessionDir(id);
      await mkdir(dir, { recursive: true });
      await this.writeAtomic(join(dir, 'transcript.md'), markdown);
      await this.writeAtomic(join(dir, 'transcript.txt'), text);
    });
  }

  /**
   * `speakers.json` (atomic: temp + rename). Callers render `file` (registry.toFile()) immediately before calling,
   * so a later change can never be overwritten by a stale render. Queue order guarantees it lands before any
   * segment event that was enqueued after it.
   */
  writeSpeakers(id: SessionId, file: SpeakersFile): Promise<boolean> {
    return this.enqueue(id, async () => {
      const dir = this.sessionDir(id);
      await mkdir(dir, { recursive: true });
      await this.writeAtomic(join(dir, 'speakers.json'), JSON.stringify(file, null, 2));
    });
  }

  /** `notes.json` (atomic) plus `notes.md`. `markdown` null leaves an existing notes.md untouched. */
  writeNotes(id: SessionId, file: { live: MeetingNotes | null; final: MeetingNotes[]; speakersRevision?: number }, markdown: string | null = null): Promise<boolean> {
    return this.enqueue(id, async () => {
      const dir = this.sessionDir(id);
      await mkdir(dir, { recursive: true });
      const body: NotesFile = {
        version: 1,
        live: file.live,
        final: file.final,
        ...(file.speakersRevision !== undefined ? { speakersRevision: file.speakersRevision } : {}),
      };
      await this.writeAtomic(join(dir, 'notes.json'), JSON.stringify(body, null, 2));
      if (markdown !== null) await this.writeAtomic(join(dir, 'notes.md'), markdown);
    });
  }

  /**
   * Rebuild a session from disk, or null if it does not exist / is unreadable.
   * v1 folders are converted in memory (legacy.ts); no file is rewritten.
   */
  async load(id: SessionId): Promise<SessionView | null> {
    if (!isValidSessionId(id)) return null;
    const dir = this.sessionDir(id);
    const raw = await readJson<{ version?: number; sessionId?: string }>(join(dir, 'session.json'));
    if (!raw || typeof raw !== 'object' || raw.sessionId !== id || (raw.version !== 1 && raw.version !== 2)) return null;
    const shape = raw as { config?: unknown; notes?: { variants?: unknown } };
    if (typeof shape.config !== 'object' || shape.config === null) return null;
    if (raw.version === 2 && !Array.isArray(shape.notes?.variants)) return null;

    const segments = await this.readSegments(dir);
    let config: SessionConfig;
    let notes: NotesInfo;
    let finalNotes: MeetingNotes[];
    let liveNotes: MeetingNotes | null = null;
    let notesSpeakersRevision: number | undefined;
    const record = raw as unknown as SessionRecord;
    let meta: Pick<SessionRecord, 'state' | 'startedAt' | 'endedAt' | 'endReason' | 'durationMs'> = record;

    if (raw.version === 1) {
      const legacy = raw as unknown as LegacyRecordFields & typeof meta;
      const parsed = await readJson<unknown>(join(dir, 'summary.json'));
      // A corrupt summary is treated like a lost one (notes failed, retryable).
      const summary = isValidLegacySummary(parsed) ? parsed : null;
      const converted = convertLegacySession(
        { config: legacy.config as LegacyConfig, summaryStatus: legacy.summaryStatus, summaryError: legacy.summaryError },
        summary,
        segments.length,
      );
      config = converted.config;
      notes = converted.notes;
      finalNotes = converted.finalNotes;
      meta = legacy;
    } else {
      config = record.config;
      const file = await readJson<NotesFile>(join(dir, 'notes.json'));
      liveNotes = file?.live ?? null;
      if (typeof file?.speakersRevision === 'number' && Number.isInteger(file.speakersRevision)) notesSpeakersRevision = file.speakersRevision;
      const stored = Array.isArray(file?.final) ? file!.final.filter((n) => n && typeof n === 'object') : [];
      notes = {
        variants: record.notes.variants.map((v) => {
          if (v.status === 'pending') return { ...v, status: 'failed' as const, error: INTERRUPTED_NOTES_ERROR };
          if (v.status === 'ready' && !stored.some((n) => n.language === v.language)) {
            return { ...v, status: 'failed' as const, error: INTERRUPTED_NOTES_ERROR };
          }
          return v;
        }),
      };
      finalNotes = notes.variants
        .filter((v) => v.status === 'ready')
        .map((v) => stored.find((n) => n.language === v.language)!);
    }

    // Missing speakers.json (v2 folders, diarization off) -> no speakers. A segment that references a speaker the
    // file lacks (crash between two writes) gets a synthesized speaker; corrupt merge chains are repaired.
    const referenced = segments.flatMap((s) => (s.speakerId !== undefined ? [s.speakerId] : []));
    const registry = SpeakerRegistry.fromFile(await readJson<unknown>(join(dir, 'speakers.json')), referenced, { log: this.log });

    // A session that was still running when the process died is reported as failed (interrupted).
    const interrupted = meta.state === 'active' || meta.state === 'detached' || meta.state === 'ending';
    const lastEnd = segments.length ? segments[segments.length - 1]!.endMs : 0;
    const durationMs =
      meta.endedAt !== null ? Math.max(0, Date.parse(meta.endedAt) - Date.parse(meta.startedAt)) : Math.max(meta.durationMs, lastEnd);

    return {
      sessionId: id,
      state: interrupted ? 'failed' : meta.state,
      config,
      startedAt: meta.startedAt,
      endedAt: meta.endedAt,
      endReason: meta.endReason ?? null,
      durationMs,
      segments,
      notes,
      liveNotes,
      finalNotes,
      ...(typeof (raw as { ownerId?: unknown }).ownerId === 'string' ? { ownerId: (raw as { ownerId: string }).ownerId } : {}),
      ...(typeof (raw as { consent?: unknown }).consent === 'object' && (raw as { consent?: unknown }).consent !== null
        ? { consent: (raw as { consent: ConsentRecord }).consent }
        : {}),
      speakers: registry.list(),
      speakersRevision: registry.revision,
      ...(notesSpeakersRevision !== undefined ? { notesSpeakersRevision } : {}),
      speakerState: registry.toFile(),
    };
  }

  private async readSegments(dir: string): Promise<TranscriptSegment[]> {
    let raw = '';
    try {
      raw = await readFile(join(dir, 'segments.jsonl'), 'utf8');
    } catch {
      return [];
    }
    const segments: TranscriptSegment[] = [];
    const byId = new Map<string, TranscriptSegment>();
    for (const line of raw.split('\n')) {
      if (line.trim() === '') continue;
      let event: SegmentEvent | TranslationEvent;
      try {
        event = JSON.parse(line) as SegmentEvent | TranslationEvent;
      } catch {
        continue; // a torn last line after a crash
      }
      if (event.kind === 'segment') {
        const { kind: _kind, ...segment } = event;
        void _kind;
        const existing = byId.get(segment.id);
        if (existing) Object.assign(existing, segment);
        else {
          byId.set(segment.id, segment);
          segments.push(segment);
        }
      } else if (event.kind === 'translation') {
        const target = byId.get(event.segmentId);
        if (!target) continue;
        const { kind: _k, segmentId: _s, ...translation } = event;
        void _k;
        void _s;
        target.translation = translation;
      }
    }
    segments.sort((a, b) => a.index - b.index);
    // Translations that never finished (crash) become failed so the UI offers a clear state.
    for (const s of segments) {
      const st = s.translation?.status;
      if (s.translation && (st === 'pending' || st === 'streaming')) {
        s.translation = {
          status: 'failed',
          language: s.translation.language,
          text: null,
          error: { code: 'TRANSLATION_FAILED', message: 'Translation was interrupted.', retryable: false },
        };
      }
    }
    return segments;
  }

  private appendLine(id: SessionId, event: SegmentEvent | TranslationEvent): Promise<boolean> {
    return this.enqueue(id, async () => {
      const dir = this.sessionDir(id);
      await mkdir(dir, { recursive: true });
      await appendFile(join(dir, 'segments.jsonl'), JSON.stringify(event) + '\n', 'utf8');
    });
  }

  private async writeAtomic(path: string, content: string): Promise<void> {
    const tmp = `${path}.${randomBytes(4).toString('hex')}.tmp`;
    await writeFile(tmp, content, 'utf8');
    await rename(tmp, path);
  }

  private enqueue(id: SessionId, op: () => Promise<void>): Promise<boolean> {
    const previous = this.chains.get(id) ?? Promise.resolve();
    const run = previous.then(async () => {
      try {
        await op();
        return true;
      } catch (err) {
        this.dirty.add(id);
        this.log.error('storage write failed', { sessionId: id, err });
        try {
          this.hooks.onWriteError?.(id, err);
        } catch {
          /* hook errors must not break the chain */
        }
        return false;
      }
    });
    this.chains.set(id, run);
    return run;
  }
}

function toRecord(view: SessionView): SessionRecord {
  return {
    version: 2,
    sessionId: view.sessionId,
    state: view.state,
    config: view.config,
    startedAt: view.startedAt,
    endedAt: view.endedAt,
    endReason: view.endReason,
    segmentCount: view.segments.length,
    durationMs: view.durationMs,
    notes: view.notes,
    ...(view.ownerId ? { ownerId: view.ownerId } : {}),
    ...(view.consent ? { consent: view.consent } : {}),
  };
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}
