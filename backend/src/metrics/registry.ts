import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks';
import type { ErrorCode, MetricsErrorCounts, MetricsResponse } from '@p01/shared';
import { VERSION } from '../version';
import type { MetricsSink, MetricsSource } from './types';

/** Size of the ring of pipelineMs samples (ARCHITECTURE §21.9). */
export const PIPELINE_SAMPLE_WINDOW = 2048;

/** Gauges owned by other components; the registry reads them on every snapshot. */
export interface MetricsGauges {
  sessions?: () => { active: number; detached: number; ending: number };
  wsConnections?: () => number;
  cost?: () => MetricsResponse['cost'];
}

export interface MetricsRegistryOptions {
  /** Clock in ms (tests inject a fake). Default Date.now. */
  now?: () => number;
  /** Window of the pipeline ring (tests use a small one). */
  window?: number;
  /** Replaces the event-loop monitor (tests). Default: perf_hooks.monitorEventLoopDelay. */
  eventLoopDelayP95Ms?: () => number | null;
  /** Replaces process.memoryUsage() (tests). */
  memory?: () => { rss: number; heapUsed: number };
  version?: string;
}

/** Counter keys that come from callers (end reasons) are restricted so nothing identifying can leak in. */
const SAFE_KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** Same pick rule as Session.logStats: the ceil(q * n)-th smallest sample. */
export function pickQuantile(sorted: readonly number[], q: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.min(sorted.length - 1, Math.ceil(q * sorted.length) - 1)]!;
}

/**
 * In-memory counters and gauges (ARCHITECTURE §21.9). Single process; nothing here is persisted and nothing holds
 * personal data: only numbers, error codes and end reasons.
 */
export class MetricsRegistry implements MetricsSource, MetricsSink {
  private readonly now: () => number;
  private readonly window: number;
  private readonly startedAtMs: number;
  private readonly version: string;
  private gauges: MetricsGauges = {};
  private histogram: IntervalHistogram | null = null;
  private readonly eventLoopOverride: (() => number | null) | null;
  private readonly memory: () => { rss: number; heapUsed: number };

  private started = 0;
  private resumed = 0;
  private readonly ended: Record<string, number> = {};
  private readonly refused: Record<string, number> = {};
  private readonly rejected = { origin: 0, perIp: 0, unauthenticated: 0, draining: 0 };
  private readonly ring: number[] = [];
  private ringNext = 0;
  private sttReconnects = 0;
  private readonly postDiar = { ok: 0, failed: 0, skipped: 0 };
  private sttDowns = 0;
  private translationDone = 0;
  private translationFailed = 0;
  private readonly notesCalls = { live: 0, final: 0, translation: 0 };
  private notesFailed = 0;
  private readonly errors: Record<string, number> = {};
  private httpTotal = 0;
  private readonly httpClass = { '2xx': 0, '3xx': 0, '4xx': 0, '5xx': 0 };

  constructor(options: MetricsRegistryOptions = {}) {
    this.now = options.now ?? Date.now;
    this.window = Math.max(1, options.window ?? PIPELINE_SAMPLE_WINDOW);
    this.startedAtMs = this.now();
    this.version = options.version ?? VERSION;
    this.eventLoopOverride = options.eventLoopDelayP95Ms ?? null;
    this.memory = options.memory ?? (() => {
      const m = process.memoryUsage();
      return { rss: m.rss, heapUsed: m.heapUsed };
    });
    if (!this.eventLoopOverride) {
      this.histogram = monitorEventLoopDelay({ resolution: 20 });
      this.histogram.enable();
    }
  }

  /** Connects gauges of other components (session manager, gateway, usage ledger). */
  bind(gauges: MetricsGauges): void {
    this.gauges = { ...this.gauges, ...gauges };
  }

  /** Stops the event-loop monitor. */
  close(): void {
    this.histogram?.disable();
    this.histogram = null;
  }

  sessionStarted(): void { this.started++; }
  sessionResumed(): void { this.resumed++; }
  sessionEnded(reason: string): void {
    const key = SAFE_KEY.test(reason) ? reason : 'other';
    this.ended[key] = (this.ended[key] ?? 0) + 1;
  }
  sessionRefused(code: ErrorCode): void { bump(this.refused, code); }
  wsRejected(reason: 'origin' | 'perIp' | 'unauthenticated' | 'draining'): void {
    if (reason in this.rejected) this.rejected[reason]++;
  }
  pipeline(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    if (this.ring.length < this.window) this.ring.push(ms);
    else this.ring[this.ringNext] = ms;
    this.ringNext = (this.ringNext + 1) % this.window;
  }
  sttReconnect(): void { this.sttReconnects++; }
  sttDown(): void { this.sttDowns++; }
  postDiarization(outcome: 'ok' | 'failed' | 'skipped'): void {
    if (outcome in this.postDiar) this.postDiar[outcome]++;
  }
  translation(ok: boolean): void {
    if (ok) this.translationDone++;
    else this.translationFailed++;
  }
  notesCall(kind: 'live' | 'final' | 'translation', ok: boolean): void {
    if (kind in this.notesCalls) this.notesCalls[kind]++;
    if (!ok) this.notesFailed++;
  }
  error(code: ErrorCode): void { bump(this.errors, code); }
  http(status: number): void {
    this.httpTotal++;
    const cls = `${Math.floor(status / 100)}xx` as keyof typeof this.httpClass;
    if (cls in this.httpClass) this.httpClass[cls]++;
  }

  snapshot(): MetricsResponse {
    const now = this.now();
    const sorted = [...this.ring].sort((a, b) => a - b);
    const mem = this.memory();
    const cost = this.gauges.cost?.() ?? {
      day: new Date(now).toISOString().slice(0, 10),
      estimateUsd: 0,
      limitUsd: null,
      limitReached: false,
      sttMinutesToday: 0,
    };
    return {
      schemaVersion: 1,
      generatedAt: new Date(now).toISOString(),
      version: this.version,
      uptimeSec: Math.max(0, Math.floor((now - this.startedAtMs) / 1000)),
      sessions: {
        ...(this.gauges.sessions?.() ?? { active: 0, detached: 0, ending: 0 }),
        startedTotal: this.started,
        resumedTotal: this.resumed,
        endedTotal: { ...this.ended },
        refusedTotal: { ...this.refused } as MetricsErrorCounts,
      },
      ws: { connections: this.gauges.wsConnections?.() ?? 0, rejectedTotal: { ...this.rejected } },
      pipelineMs: { p50: pickQuantile(sorted, 0.5), p95: pickQuantile(sorted, 0.95), samples: sorted.length, window: this.window },
      stt: {
        reconnectsTotal: this.sttReconnects,
        downTotal: this.sttDowns,
        postDiarization: { okTotal: this.postDiar.ok, failedTotal: this.postDiar.failed, skippedTotal: this.postDiar.skipped },
      },
      translation: { doneTotal: this.translationDone, failedTotal: this.translationFailed },
      notes: { callsTotal: { ...this.notesCalls }, failedTotal: this.notesFailed },
      errorsTotal: { ...this.errors } as MetricsErrorCounts,
      http: { requestsTotal: this.httpTotal, byStatusClass: { ...this.httpClass } },
      cost: { ...cost },
      process: { rssBytes: mem.rss, heapUsedBytes: mem.heapUsed, eventLoopDelayP95Ms: this.eventLoopP95() },
    };
  }

  private eventLoopP95(): number | null {
    if (this.eventLoopOverride) return this.eventLoopOverride();
    const h = this.histogram;
    if (!h || h.count === 0) return null;
    return Math.round((h.percentile(95) / 1e6) * 100) / 100;
  }
}

function bump(target: Record<string, number>, key: string): void {
  target[key] = (target[key] ?? 0) + 1;
}
