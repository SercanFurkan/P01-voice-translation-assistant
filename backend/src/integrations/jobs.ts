import type { ExportDestination, ExportInclude, ExportJob, ExportJobUpdateMessage, JobDestination, LanguageCode } from '@p01/shared';
import { buildExportDocument } from '../export/doc-model';
import type { Logger } from '../log';
import type { SessionView } from '../session/view';
import { exportSpeakerDirectory } from '../speakers/resolve';
import { ExportError } from './errors';
import { GoogleDocsClient } from './google/drive';
import { sleepMs, Throttle } from './http';
import { NotionClient } from './notion/client';
import type { IntegrationService } from './service';
import type { ExportJobRow } from './stores';

export interface ExportJobParams {
  jobId: string;
  userId: string;
  sessionId: string;
  destination: ExportDestination;
  lang: LanguageCode | 'all';
  include: ExportInclude[];
  /** Notion only, already normalised. */
  parentPageId?: string;
  /** Google Docs only. */
  folderId?: string;
}

export interface ExportJobRunnerOptions {
  service: IntegrationService;
  log: Logger;
  /** Loads the session at job start (memory first, then disk). */
  findSession: (sessionId: string) => Promise<SessionView | null>;
  /** Pushes to the owner's v3 connections. */
  notify: (userId: string, message: ExportJobUpdateMessage) => void;
  concurrency?: number;
  /** At most this many running jobs of one user (others of that user wait; other users' jobs may overtake). Default: unlimited. */
  perUserLimit?: number;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Minimum gap between Notion requests of one user (§18.6). Default 334 ms. */
  notionGapMs?: number;
}

export const MAX_PENDING_JOBS_PER_USER = 3;

/** A job of any kind: what to show (`destination`) and what to run. `run` throws ExportError for expected failures. */
export interface JobTask {
  userId: string;
  sessionId: string;
  destination: JobDestination;
  run: (jobId: string) => Promise<{ url?: string }>;
}

interface QueuedJob extends JobTask {
  jobId: string;
}

export function toExportJob(row: ExportJobRow): ExportJob {
  return {
    jobId: row.id,
    sessionId: row.sessionId,
    destination: row.destination,
    status: row.status,
    ...(row.url ? { url: row.url } : {}),
    ...(row.errorCode ? { error: { code: row.errorCode, message: row.errorMessage ?? '', retryable: row.retryable ?? false } } : {}),
    createdAt: new Date(row.createdAt).toISOString(),
    updatedAt: new Date(row.updatedAt).toISOString(),
  };
}

/**
 * In-process export queue (ARCHITECTURE §18.5): concurrency 2, every transition is persisted first and then pushed to
 * the owner's v3 connections. Jobs do not survive a restart (pending → failed at startup).
 */
export class ExportJobRunner {
  private readonly queue: QueuedJob[] = [];
  private active = 0;
  private readonly activeByUser = new Map<string, number>();
  /** Runners sharing the job store whose work `whenIdle` also waits for. */
  readonly peers: ExportJobRunner[] = [];
  /** Notion throttle of a user, kept only while that user has a Notion job running. */
  private readonly throttles = new Map<string, { throttle: Throttle; users: number }>();
  private readonly idle: Array<() => void> = [];
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(private readonly options: ExportJobRunnerOptions) {
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? sleepMs;
  }

  /** Persists a new pending job, announces it and queues it. */
  submit(params: Omit<ExportJobParams, 'jobId'>): ExportJob {
    return this.submitTask({
      userId: params.userId,
      sessionId: params.sessionId,
      destination: params.destination,
      run: () => this.execute(params as ExportJobParams),
    });
  }

  /** Persists a new pending job of any kind (email, Slack, webhook, …), announces it and queues it. */
  submitTask(task: JobTask): ExportJob {
    const row = this.options.service.jobStore.create({ userId: task.userId, sessionId: task.sessionId, destination: task.destination, now: this.now() });
    this.push(row);
    this.queue.push({ ...task, jobId: row.id });
    this.pump();
    return toExportJob(row);
  }


  /** Records a job that is refused up front: created as `failed`, announced, never queued. */
  submitFailed(task: Omit<JobTask, 'run'>, error: ExportError): ExportJob {
    const { jobStore } = this.options.service;
    const row = jobStore.create({ userId: task.userId, sessionId: task.sessionId, destination: task.destination, now: this.now() });
    jobStore.markFailed(row.id, error.toInfo(), this.now());
    const failed = jobStore.find(row.id)!;
    this.push(failed);
    return toExportJob(failed);
  }

  /** Resolves when nothing is queued or running (tests). */
  async whenIdle(): Promise<void> {
    for (;;) {
      if (this.active !== 0 || this.queue.length !== 0) await new Promise<void>((resolve) => this.idle.push(resolve));
      for (const peer of this.peers) await peer.whenIdle();
      if (this.active === 0 && this.queue.length === 0) return;
    }
  }

  private push(row: ExportJobRow): void {
    this.options.notify(row.userId, { type: 'export.job', job: toExportJob(row) });
  }

  private pump(): void {
    const limit = this.options.concurrency ?? 2;
    const perUser = this.options.perUserLimit ?? Infinity;
    while (this.active < limit) {
      const at = this.queue.findIndex((j) => (this.activeByUser.get(j.userId) ?? 0) < perUser);
      if (at === -1) break;
      const params = this.queue.splice(at, 1)[0]!;
      this.active++;
      this.activeByUser.set(params.userId, (this.activeByUser.get(params.userId) ?? 0) + 1);
      void this.run(params).catch((err: unknown) => this.options.log.error('export job bookkeeping failed', { err })).finally(() => {
        this.active--;
        const left = (this.activeByUser.get(params.userId) ?? 1) - 1;
        if (left <= 0) this.activeByUser.delete(params.userId);
        else this.activeByUser.set(params.userId, left);
        this.pump();
        if (this.active === 0 && this.queue.length === 0) for (const r of this.idle.splice(0)) r();
      });
    }
  }

  private acquireThrottle(userId: string): Throttle {
    let entry = this.throttles.get(userId);
    if (!entry) {
      entry = { throttle: new Throttle(this.options.notionGapMs ?? 334, this.now, this.sleep), users: 0 };
      this.throttles.set(userId, entry);
    }
    entry.users++;
    return entry.throttle;
  }

  private releaseThrottle(userId: string): void {
    const entry = this.throttles.get(userId);
    if (entry && --entry.users <= 0) this.throttles.delete(userId);
  }

  /** Number of users with a live throttle (tests). */
  get throttleCount(): number {
    return this.throttles.size;
  }

  private async execute(p: ExportJobParams): Promise<{ url: string }> {
    const { service } = this.options;
    const view = await this.options.findSession(p.sessionId);
    if (!view) throw new ExportError('EXPORT_FAILED', 'The session is no longer available.', false);
    const doc = buildExportDocument(view, { lang: p.lang, include: p.include, speakers: exportSpeakerDirectory(view) });
    const tokens = service.tokenAccess(p.userId, p.destination);
    if (p.destination === 'notion') {
      const client = new NotionClient({
        apiBase: service.endpoints.notion.apiBase,
        tokens,
        retry: { sleep: this.sleep, throttle: this.acquireThrottle(p.userId) },
      });
      try {
        return await client.exportDocument(doc, p.parentPageId);
      } finally {
        this.releaseThrottle(p.userId);
      }
    }
    const client = new GoogleDocsClient({ uploadUrl: service.endpoints.google.uploadUrl, tokens, retry: { sleep: this.sleep } });
    return client.exportDocument(doc, { startedAt: view.startedAt, ...(p.folderId ? { folderId: p.folderId } : {}) });
  }

  private async run(p: QueuedJob): Promise<void> {
    const { jobStore } = this.options.service;
    const started = this.now();
    let errorCode: string | undefined;
    let httpStatus: number | undefined;
    let status: 'done' | 'failed' = 'done';
    try {
      const { url } = await p.run(p.jobId);
      jobStore.markDone(p.jobId, url ?? null, this.now());
    } catch (err) {
      status = 'failed';
      if (!(err instanceof ExportError)) {
        // Never the message: it could hold content, paths or provider text.
        this.options.log.error('export job failed unexpectedly', { jobId: p.jobId, errName: err instanceof Error ? err.name : 'unknown' });
      }
      const error = err instanceof ExportError ? err : new ExportError('EXPORT_FAILED', 'The export failed unexpectedly.', true);
      errorCode = error.code;
      httpStatus = error.httpStatus;
      jobStore.markFailed(p.jobId, error.toInfo(), this.now());
    }
    const row = jobStore.find(p.jobId);
    if (row) this.push(row);
    // §18.8: ids, outcome and timing only; never content, titles, tokens or provider bodies.
    this.options.log.info('export job finished', {
      jobId: p.jobId,
      sessionId: p.sessionId,
      destination: p.destination,
      status,
      durationMs: this.now() - started,
      ...(errorCode ? { errorCode } : {}),
      ...(httpStatus ? { httpStatus } : {}),
    });
  }
}
