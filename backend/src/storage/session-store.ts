import { randomBytes } from 'node:crypto';
import { appendFile, mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ErrorInfo,
  MeetingSummary,
  SegmentTranslation,
  SessionConfig,
  SessionId,
  SessionState,
  SummaryStatus,
  TranscriptSegment,
} from '@p01/shared';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';

/** Format of `session.json`. The resume token is deliberately never stored. */
export interface SessionRecord {
  version: 1;
  sessionId: SessionId;
  state: SessionState;
  config: SessionConfig;
  startedAt: string;
  endedAt: string | null;
  endReason: string | null;
  segmentCount: number;
  durationMs: number;
  summaryStatus: SummaryStatus;
  summaryError: ErrorInfo | null;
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

  async init(view: SessionView, endReason: string | null = null): Promise<boolean> {
    return this.enqueue(view.sessionId, async () => {
      await mkdir(this.sessionDir(view.sessionId), { recursive: true });
      await this.writeAtomic(join(this.sessionDir(view.sessionId), 'session.json'), JSON.stringify(toRecord(view, endReason), null, 2));
    });
  }

  writeRecord(view: SessionView, endReason: string | null = null): Promise<boolean> {
    return this.enqueue(view.sessionId, async () => {
      await mkdir(this.sessionDir(view.sessionId), { recursive: true });
      await this.writeAtomic(join(this.sessionDir(view.sessionId), 'session.json'), JSON.stringify(toRecord(view, endReason), null, 2));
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

  writeSummary(id: SessionId, summary: MeetingSummary, markdown: string): Promise<boolean> {
    return this.enqueue(id, async () => {
      const dir = this.sessionDir(id);
      await mkdir(dir, { recursive: true });
      await this.writeAtomic(join(dir, 'summary.json'), JSON.stringify(summary, null, 2));
      await this.writeAtomic(join(dir, 'summary.md'), markdown);
    });
  }

  /** Rebuild a session from disk, or null if it does not exist / is unreadable. */
  async load(id: SessionId): Promise<SessionView | null> {
    if (!isValidSessionId(id)) return null;
    const dir = this.sessionDir(id);
    const record = await readJson<SessionRecord>(join(dir, 'session.json'));
    if (!record || record.version !== 1 || record.sessionId !== id) return null;

    const segments = await this.readSegments(dir);
    const summary = await readJson<MeetingSummary>(join(dir, 'summary.json'));

    // A session that was still running when the process died is reported as failed (interrupted).
    const interrupted = record.state === 'active' || record.state === 'detached' || record.state === 'ending';
    let summaryStatus = record.summaryStatus;
    let summaryError = record.summaryError;
    if (summary) {
      summaryStatus = 'ready';
      summaryError = null;
    } else if (summaryStatus === 'pending') {
      summaryStatus = 'failed';
      summaryError = { code: 'SUMMARY_FAILED', message: 'The server stopped before the summary was finished.', retryable: true };
    }
    const lastEnd = segments.length ? segments[segments.length - 1]!.endMs : 0;
    const durationMs =
      record.endedAt !== null ? Math.max(0, Date.parse(record.endedAt) - Date.parse(record.startedAt)) : Math.max(record.durationMs, lastEnd);

    return {
      sessionId: id,
      state: interrupted ? 'failed' : record.state,
      config: record.config,
      startedAt: record.startedAt,
      endedAt: record.endedAt,
      durationMs,
      segments,
      summaryStatus,
      summary: summary ?? null,
      summaryError,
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

function toRecord(view: SessionView, endReason: string | null): SessionRecord {
  return {
    version: 1,
    sessionId: view.sessionId,
    state: view.state,
    config: view.config,
    startedAt: view.startedAt,
    endedAt: view.endedAt,
    endReason,
    segmentCount: view.segments.length,
    durationMs: view.durationMs,
    summaryStatus: view.summaryStatus,
    summaryError: view.summaryError,
  };
}

async function readJson<T>(path: string): Promise<T | null> {
  try {
    return JSON.parse(await readFile(path, 'utf8')) as T;
  } catch {
    return null;
  }
}
