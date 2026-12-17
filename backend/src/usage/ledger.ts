import type { AccountUsageRecord, NotesUsage, SessionId } from '@p01/shared';
import type { Database } from '../db/database';
import type { Logger } from '../log';
import { DEFAULT_PRICES, maxLlmPrice, maxSttPrice, type UsagePrices } from './prices';

/** Pending deltas are written at most this often (ARCHITECTURE 21.7). */
export const USAGE_FLUSH_MS = 30_000;
/** usage_sessions and usage_user_days rows older than this are pruned daily. */
export const USAGE_RETENTION_DAYS = 400;
const DAY_MS = 86_400_000;

export interface UsageMeter {
  /** Every binary frame written to the STT (Session.writeAudio). */
  addAudioMs(ms: number): void;
  /**
   * Post-meeting speaker pass (ARCHITECTURE §17.13): the file transcription of `ms` of audio with `model`. Adds cost
   * only; the audio minutes (limits, dashboards) were already counted live.
   */
  addPostStt(model: string, ms: number): void;
  /** usage null: the estimate is used and the row is flagged translation_estimated. */
  addTranslation(model: string, usage: NotesUsage | null, estimate: NotesUsage): void;
  /** usage null: `estimate` (when given) is used and the row is flagged estimated; without it the call counts 0 tokens. */
  addNotes(kind: 'live' | 'final' | 'translation', model: string, usage: NotesUsage | null, estimate?: NotesUsage): void;
  /** Running totals of this process for the session (end-of-session log line). */
  totals(): { sttAudioMs: number; translationTokens: number; costUsd: number };
}

export interface UsageClock {
  now(): number;
}

export interface UsageLedgerOptions {
  db: Database;
  log: Logger;
  /** DAILY_COST_LIMIT_USD; null = guard off. */
  dailyCostLimitUsd: number | null;
  /** STT model id recorded on new sessions. */
  sttModel: string;
  /** Services running in mock mode cost nothing. */
  mock: { stt: boolean; translation: boolean; notes: boolean; liveNotes: boolean };
  prices?: UsagePrices;
  clock?: UsageClock;
  setInterval?: typeof setInterval;
  clearInterval?: typeof clearInterval;
}

interface Delta {
  audioMs: number;
  translationCalls: number;
  translationIn: number;
  translationOut: number;
  estimated: boolean;
  notesLive: number;
  notesFinal: number;
  notesTranslation: number;
  notesIn: number;
  notesOut: number;
  costMicro: number;
}

const emptyDelta = (): Delta => ({
  audioMs: 0, translationCalls: 0, translationIn: 0, translationOut: 0, estimated: false,
  notesLive: 0, notesFinal: 0, notesTranslation: 0, notesIn: 0, notesOut: 0, costMicro: 0,
});

interface MeterState {
  sessionId: SessionId;
  ownerId: string | null;
  startedAtMs: number;
  sttModel: string;
  /** First meter of a newly started session counts in usage_global_days.sessions. */
  countSession: boolean;
  pending: Delta;
  /** Sub-micro-USD remainder carried between additions. */
  carry: number;
  released: boolean;
  totalAudioMs: number;
  totalTokens: number;
  totalMicro: number;
}

export const utcDay = (ms: number): string => new Date(ms).toISOString().slice(0, 10);
const nextUtcMidnight = (ms: number): number => Math.floor(ms / DAY_MS) * DAY_MS + DAY_MS;

/** Milliseconds until the next UTC midnight (retryAfterMs of the daily limits). */
export function msUntilUtcMidnight(ms: number): number {
  return nextUtcMidnight(ms) - ms;
}

/**
 * Usage and cost records (ARCHITECTURE 21.7). Synchronous SQL; all state is in the DB except the deltas not yet
 * flushed. Rows hold numbers only, never content.
 */
export class UsageLedger {
  private readonly db: Database;
  private readonly log: Logger;
  private readonly clock: UsageClock;
  private readonly prices: UsagePrices;
  private readonly meters = new Map<SessionId, { state: MeterState; meter: UsageMeter }>();
  /** The UTC day the pending deltas belong to. */
  private day: string;
  private readonly warnedModels = new Set<string>();
  private alerted80 = '';
  private alerted100 = '';
  private pruneDay = '';
  private timer: ReturnType<typeof setInterval> | null = null;
  private closed = false;

  constructor(private readonly opts: UsageLedgerOptions) {
    this.db = opts.db;
    this.log = opts.log;
    this.clock = opts.clock ?? { now: () => Date.now() };
    this.prices = opts.prices ?? DEFAULT_PRICES;
    this.day = utcDay(this.clock.now());
  }

  meter(sessionId: SessionId, ownerId: string | null, startedAtMs: number, isNew = false): UsageMeter {
    const existing = this.meters.get(sessionId);
    if (existing) return existing.meter;
    const state: MeterState = {
      sessionId, ownerId, startedAtMs, sttModel: this.opts.sttModel, countSession: isNew, pending: emptyDelta(),
      carry: 0, released: false, totalAudioMs: 0, totalTokens: 0, totalMicro: 0,
    };
    const meter: UsageMeter = {
      addAudioMs: (ms) => this.addAudio(state, ms),
      addPostStt: (model, ms) => this.addPostStt(state, model, ms),
      addTranslation: (model, usage, estimate) => this.addTranslation(state, model, usage, estimate),
      addNotes: (kind, model, usage, estimate) => this.addNotes(state, kind, model, usage, estimate),
      totals: () => ({ sttAudioMs: state.totalAudioMs, translationTokens: state.totalTokens, costUsd: state.totalMicro / 1e6 }),
    };
    this.meters.set(sessionId, { state, meter });
    return meter;
  }

  /** Flushed DB value plus pending in-memory deltas, for the current UTC day. */
  todayCostUsd(): number {
    this.rollDay();
    const row = this.db.prepare('SELECT cost_micro_usd AS c FROM usage_global_days WHERE day = ?').get(this.day);
    let micro = Number(row?.c ?? 0);
    for (const { state } of this.meters.values()) micro += state.pending.costMicro;
    return micro / 1e6;
  }

  sttMinutesToday(): number {
    this.rollDay();
    const row = this.db.prepare('SELECT stt_audio_ms AS a FROM usage_global_days WHERE day = ?').get(this.day);
    let ms = Number(row?.a ?? 0);
    for (const { state } of this.meters.values()) ms += state.pending.audioMs;
    return Math.round(ms / 60_000);
  }

  userMinutesToday(userId: string): number {
    this.rollDay();
    const row = this.db.prepare('SELECT stt_audio_ms AS a FROM usage_user_days WHERE user_id = ? AND day = ?').get(userId, this.day);
    let ms = Number(row?.a ?? 0);
    for (const { state } of this.meters.values()) if (state.ownerId === userId) ms += state.pending.audioMs;
    return ms / 60_000;
  }

  /** True when the estimate reached the limit. Logs the 80 % and 100 % alerts (once per UTC day each). */
  costLimitReached(): boolean {
    const limit = this.opts.dailyCostLimitUsd;
    if (limit === null) return false;
    const estimate = this.todayCostUsd();
    const fields = { day: this.day, estimateUsd: round2(estimate), limitUsd: limit };
    if (estimate >= limit) {
      if (this.alerted100 !== this.day) {
        this.alerted100 = this.day;
        this.alerted80 = this.day;
        this.log.error('daily cost limit reached', fields);
      }
      return true;
    }
    if (estimate >= limit * 0.8 && this.alerted80 !== this.day) {
      this.alerted80 = this.day;
      this.log.warn('daily cost at 80%', fields);
    }
    return false;
  }

  /** Snapshot for the metrics `cost` block. Does not log alerts. */
  costSnapshot(): { day: string; estimateUsd: number; limitUsd: number | null; limitReached: boolean; sttMinutesToday: number } {
    const estimate = this.todayCostUsd();
    const limit = this.opts.dailyCostLimitUsd;
    return {
      day: this.day,
      estimateUsd: round2(estimate),
      limitUsd: limit,
      limitReached: limit !== null && estimate >= limit,
      sttMinutesToday: this.sttMinutesToday(),
    };
  }

  /**
   * The account is about to be deleted: write what is pending, then detach the user's meters so later deltas are
   * recorded as anonymous (a deleted user id must never reach an INSERT).
   */
  forgetUser(userId: string): void {
    try {
      this.flushPending();
    } catch (err) {
      this.log.warn('usage flush failed', { err });
    }
    for (const { state } of this.meters.values()) if (state.ownerId === userId) state.ownerId = null;
  }

  /** The session is gone from memory: its meter is dropped after the next flush. */
  release(sessionId: SessionId): void {
    const m = this.meters.get(sessionId);
    if (!m) return;
    m.state.released = true;
    if (isEmpty(m.state.pending) && !m.state.countSession) this.meters.delete(sessionId);
  }

  /** Writes pending deltas in ONE transaction: upsert usage_sessions, add to usage_user_days and usage_global_days. */
  flush(): void {
    this.rollDay();
    this.flushPending();
    this.costLimitReached();
  }

  start(): void {
    if (this.timer) return;
    const set = this.opts.setInterval ?? setInterval;
    this.timer = set(() => {
      try {
        this.flush();
        this.pruneOncePerDay();
      } catch (err) {
        this.log.warn('usage flush failed', { err });
      }
    }, USAGE_FLUSH_MS);
    (this.timer as { unref?: () => void }).unref?.();
    this.pruneOncePerDay();
  }

  /** Final flush. Safe to call twice. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    if (this.timer) (this.opts.clearInterval ?? clearInterval)(this.timer);
    this.timer = null;
    try {
      this.flush();
    } catch (err) {
      this.log.error('usage final flush failed', { err });
    }
  }

  /** Account export (ARCHITECTURE 20.12): rows of the user, oldest first. Includes pending deltas. */
  recordsOf(userId: string): AccountUsageRecord[] {
    this.flushPending();
    const rows = this.db
      .prepare(
        `SELECT session_id, day, started_at_ms, stt_audio_ms, translation_input_tokens, translation_output_tokens,
                notes_input_tokens, notes_output_tokens, cost_micro_usd
           FROM usage_sessions WHERE user_id = ? ORDER BY started_at_ms ASC, session_id ASC`,
      )
      .all(userId);
    return rows.map((r) => ({
      sessionId: String(r.session_id),
      day: String(r.day),
      startedAt: new Date(Number(r.started_at_ms)).toISOString(),
      sttAudioMs: Number(r.stt_audio_ms),
      translationInputTokens: Number(r.translation_input_tokens),
      translationOutputTokens: Number(r.translation_output_tokens),
      notesInputTokens: Number(r.notes_input_tokens),
      notesOutputTokens: Number(r.notes_output_tokens),
      estimatedCostUsd: Number(r.cost_micro_usd) / 1e6,
    }));
  }

  /** Deletes usage_sessions and usage_user_days rows older than the retention. Returns the rows removed. */
  prune(): number {
    const cutoffMs = this.clock.now() - USAGE_RETENTION_DAYS * DAY_MS;
    const cutoffDay = utcDay(cutoffMs);
    const a = this.db.prepare('DELETE FROM usage_sessions WHERE started_at_ms < ?').run(cutoffMs);
    const b = this.db.prepare('DELETE FROM usage_user_days WHERE day < ?').run(cutoffDay);
    return Number(a.changes) + Number(b.changes);
  }

  /* ---- internals ---- */

  private pruneOncePerDay(): void {
    const today = utcDay(this.clock.now());
    if (this.pruneDay === today) return;
    this.pruneDay = today;
    this.prune();
  }

  /** When the UTC day changed: write everything pending to the day it was collected on. */
  private rollDay(): void {
    const today = utcDay(this.clock.now());
    if (today === this.day) return;
    try {
      this.flushPending();
    } catch (err) {
      this.log.warn('usage flush failed', { err }); // the session pipeline must never break on bookkeeping
    }
    this.day = today;
  }

  private addAudio(state: MeterState, ms: number): void {
    if (!(ms > 0)) return;
    this.rollDay();
    state.pending.audioMs += ms;
    state.totalAudioMs += ms;
    const rate = this.opts.mock.stt ? 0 : this.sttPrice(state.sttModel);
    this.addCost(state, (ms * rate) / 3.6);
  }

  private addPostStt(state: MeterState, model: string, ms: number): void {
    if (!(ms > 0)) return;
    this.rollDay();
    this.addCost(state, this.opts.mock.stt ? 0 : (ms * this.sttPrice(model)) / 3.6);
  }

  private addTranslation(state: MeterState, model: string, usage: NotesUsage | null, estimate: NotesUsage): void {
    this.rollDay();
    const used = usage ?? estimate;
    const p = state.pending;
    p.translationCalls++;
    p.translationIn += used.inputTokens;
    p.translationOut += used.outputTokens;
    if (usage === null) p.estimated = true;
    state.totalTokens += used.inputTokens + used.outputTokens;
    this.addCost(state, this.opts.mock.translation ? 0 : this.llmCost(model, used));
  }

  private addNotes(state: MeterState, kind: 'live' | 'final' | 'translation', model: string, usage: NotesUsage | null, estimate?: NotesUsage): void {
    this.rollDay();
    const p = state.pending;
    if (usage === null && estimate) p.estimated = true; // failed, aborted or unreported calls are still paid for
    if (kind === 'live') p.notesLive++;
    else if (kind === 'final') p.notesFinal++;
    else p.notesTranslation++;
    const used = usage ?? estimate ?? { inputTokens: 0, outputTokens: 0 };
    p.notesIn += used.inputTokens;
    p.notesOut += used.outputTokens;
    const mock = kind === 'live' ? this.opts.mock.liveNotes : kind === 'final' ? this.opts.mock.notes : this.opts.mock.translation;
    this.addCost(state, mock ? 0 : this.llmCost(model, used));
  }

  private sttPrice(model: string): number {
    const known = this.prices.sttUsdPerHour[model];
    if (known !== undefined) return known;
    this.warnUnknown(model);
    return maxSttPrice(this.prices);
  }

  private llmCost(model: string, usage: NotesUsage): number {
    const price = this.prices.llm[model] ?? (this.warnUnknown(model), maxLlmPrice(this.prices));
    return usage.inputTokens * price.inUsdPerMTok + usage.outputTokens * price.outUsdPerMTok;
  }

  private warnUnknown(model: string): void {
    if (this.warnedModels.has(model)) return;
    this.warnedModels.add(model);
    this.log.warn(`usage price unknown ${model}`);
  }

  /** Adds exact (fractional) micro-USD; whole units go to the delta, the remainder is carried. */
  private addCost(state: MeterState, microUsd: number): void {
    state.carry += microUsd;
    const whole = Math.floor(state.carry + 1e-9);
    if (whole > 0) {
      state.carry -= whole;
      state.pending.costMicro += whole;
      state.totalMicro += whole;
    }
  }

  private flushPending(): void {
    const now = this.clock.now();
    const day = this.day;
    const dirty = [...this.meters.values()].map((m) => m.state).filter((s) => s.countSession || !isEmpty(s.pending));
    if (dirty.length === 0) return;
    const upsertSession = this.db.prepare(
      `INSERT INTO usage_sessions (session_id, user_id, day, started_at_ms, updated_at_ms, stt_model, stt_audio_ms,
         translation_calls, translation_input_tokens, translation_output_tokens, translation_estimated,
         notes_live_calls, notes_final_calls, notes_translation_calls, notes_input_tokens, notes_output_tokens, cost_micro_usd)
       VALUES (?, (SELECT id FROM users WHERE id = ?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(session_id) DO UPDATE SET
         updated_at_ms = excluded.updated_at_ms,
         stt_audio_ms = stt_audio_ms + excluded.stt_audio_ms,
         translation_calls = translation_calls + excluded.translation_calls,
         translation_input_tokens = translation_input_tokens + excluded.translation_input_tokens,
         translation_output_tokens = translation_output_tokens + excluded.translation_output_tokens,
         translation_estimated = MAX(translation_estimated, excluded.translation_estimated),
         notes_live_calls = notes_live_calls + excluded.notes_live_calls,
         notes_final_calls = notes_final_calls + excluded.notes_final_calls,
         notes_translation_calls = notes_translation_calls + excluded.notes_translation_calls,
         notes_input_tokens = notes_input_tokens + excluded.notes_input_tokens,
         notes_output_tokens = notes_output_tokens + excluded.notes_output_tokens,
         cost_micro_usd = cost_micro_usd + excluded.cost_micro_usd`,
    );
    // Only for users that still exist: a deleted account must not block the flush (foreign key).
    const addUserDay = this.db.prepare(
      `INSERT INTO usage_user_days (user_id, day, stt_audio_ms, cost_micro_usd)
       SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM users WHERE id = ?)
       ON CONFLICT(user_id, day) DO UPDATE SET stt_audio_ms = stt_audio_ms + excluded.stt_audio_ms,
         cost_micro_usd = cost_micro_usd + excluded.cost_micro_usd`,
    );
    const addGlobalDay = this.db.prepare(
      `INSERT INTO usage_global_days (day, stt_audio_ms, cost_micro_usd, sessions) VALUES (?, ?, ?, ?)
       ON CONFLICT(day) DO UPDATE SET stt_audio_ms = stt_audio_ms + excluded.stt_audio_ms,
         cost_micro_usd = cost_micro_usd + excluded.cost_micro_usd, sessions = sessions + excluded.sessions`,
    );
    let audioMs = 0;
    let cost = 0;
    let sessions = 0;
    let failed = 0;
    this.db.exec('BEGIN');
    try {
      for (const s of dirty) {
        const p = s.pending;
        // The global totals always get the delta. A record that fails alone is logged and dropped, never retried
        // forever, so it cannot block the records of other sessions.
        audioMs += p.audioMs;
        cost += p.costMicro;
        if (s.countSession) sessions++;
        try {
          upsertSession.run(
            s.sessionId, s.ownerId, utcDay(s.startedAtMs), s.startedAtMs, now, s.sttModel, p.audioMs,
            p.translationCalls, p.translationIn, p.translationOut, p.estimated ? 1 : 0,
            p.notesLive, p.notesFinal, p.notesTranslation, p.notesIn, p.notesOut, p.costMicro,
          );
          if (s.ownerId !== null) addUserDay.run(s.ownerId, day, p.audioMs, p.costMicro, s.ownerId);
        } catch {
          failed++;
        }
      }
      addGlobalDay.run(day, audioMs, cost, sessions);
      this.db.exec('COMMIT');
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
    if (failed > 0) this.log.warn('usage records skipped', { count: failed });
    for (const s of dirty) {
      s.pending = emptyDelta();
      s.countSession = false;
      if (s.released) this.meters.delete(s.sessionId);
    }
  }
}

function isEmpty(d: Delta): boolean {
  return d.audioMs === 0 && d.translationCalls === 0 && d.notesLive === 0 && d.notesFinal === 0 && d.notesTranslation === 0 &&
    d.translationIn === 0 && d.translationOut === 0 && d.notesIn === 0 && d.notesOut === 0 && d.costMicro === 0;
}

const round2 = (n: number): number => Math.round(n * 100) / 100;
