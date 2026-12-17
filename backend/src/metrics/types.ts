import type { ErrorCode, MetricsResponse } from '@p01/shared';
export interface MetricsSource { snapshot(): MetricsResponse }
export interface HealthProbe {
  /** True after SIGTERM (main.ts → app.beginDrain()). */
  readonly draining: boolean;
  /** SELECT 1 on the database; false on any error. Never throws. */
  databaseOk(): boolean;
}
export interface MetricsSink {
  sessionStarted(): void; sessionResumed(): void; sessionEnded(reason: string): void;
  sessionRefused(code: ErrorCode): void; wsRejected(reason: 'origin' | 'perIp' | 'unauthenticated' | 'draining'): void;
  pipeline(ms: number): void; sttReconnect(): void; sttDown(): void;
  translation(ok: boolean): void; notesCall(kind: 'live' | 'final' | 'translation', ok: boolean): void;
  error(code: ErrorCode): void; http(status: number): void;
  /** Outcome of one post-meeting speaker pass (ARCHITECTURE §17.13). Optional so test sinks need not implement it. */
  postDiarization?(outcome: 'ok' | 'failed' | 'skipped'): void;
}
