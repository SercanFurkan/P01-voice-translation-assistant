import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { migrate } from '../src/db/database';
import type { Logger } from '../src/log';
import { DEFAULT_PRICES, estimateTranslationUsage, estimateTokens } from '../src/usage/prices';
import { UsageLedger, USAGE_FLUSH_MS, USAGE_RETENTION_DAYS, msUntilUtcMidnight, utcDay } from '../src/usage/ledger';

const T0 = Date.UTC(2026, 11, 4, 10, 0, 0);
const DAY = 86_400_000;

function setup(opts: { limit?: number | null; mock?: boolean; db?: DatabaseSync; t?: { v: number }; prices?: typeof DEFAULT_PRICES } = {}) {
  const db = opts.db ?? new DatabaseSync(':memory:');
  if (!opts.db) {
    db.exec('PRAGMA foreign_keys = ON');
    migrate(db);
    for (const id of ['u1', 'u2']) db.prepare('INSERT INTO users (id, name, email, password_hash, created_at) VALUES (?, ?, ?, ?, ?)').run(id, id, `${id}@x.test`, 'h', 1);
  }
  const t = opts.t ?? { v: T0 };
  const logs: Array<{ level: string; msg: string; fields?: Record<string, unknown> }> = [];
  const log = {
    debug() {}, child() { return log; },
    info: (msg: string, fields?: Record<string, unknown>) => void logs.push({ level: 'info', msg, fields }),
    warn: (msg: string, fields?: Record<string, unknown>) => void logs.push({ level: 'warn', msg, fields }),
    error: (msg: string, fields?: Record<string, unknown>) => void logs.push({ level: 'error', msg, fields }),
  } as unknown as Logger;
  const m = opts.mock ?? false;
  const ledger = new UsageLedger({
    db, log, dailyCostLimitUsd: opts.limit ?? null, sttModel: 'stt-rt-v6',
    mock: { stt: m, translation: m, notes: m, liveNotes: m },
    clock: { now: () => t.v }, ...(opts.prices ? { prices: opts.prices } : {}),
  });
  return { db, ledger, t, logs };
}
const one = (db: DatabaseSync, sql: string, ...p: Array<string | number>) => db.prepare(sql).get(...p)!;

describe('UsageLedger', () => {
  it('writes audio, tokens and cost to all three tables on flush', () => {
    const { db, ledger } = setup();
    const m = ledger.meter('s1', 'u1', T0, true);
    m.addAudioMs(3_600_000); // one hour of audio = $0.12
    m.addTranslation('claude-haiku-5-5', { inputTokens: 1000, outputTokens: 200 }, { inputTokens: 1, outputTokens: 1 });
    m.addNotes('live', 'claude-haiku-5-5', { inputTokens: 100, outputTokens: 10 });
    m.addNotes('final', 'claude-sonnet-5-5', { inputTokens: 1000, outputTokens: 100 });
    m.addNotes('translation', 'claude-haiku-5-5', null);
    expect(one(db, 'SELECT COUNT(*) AS n FROM usage_sessions').n).toBe(0); // nothing before flush
    ledger.flush();
    const s = one(db, "SELECT * FROM usage_sessions WHERE session_id = 's1'");
    expect(s).toMatchObject({
      user_id: 'u1', day: '2026-12-04', stt_model: 'stt-rt-v6', stt_audio_ms: 3_600_000, translation_calls: 1,
      translation_input_tokens: 1000, translation_output_tokens: 200, translation_estimated: 0,
      notes_live_calls: 1, notes_final_calls: 1, notes_translation_calls: 1, notes_input_tokens: 1100, notes_output_tokens: 110,
    });
    expect(s.cost_micro_usd).toBe(120_000 + 200 + 15 + 3000);
    expect(one(db, "SELECT * FROM usage_user_days WHERE user_id = 'u1'")).toMatchObject({ day: '2026-12-04', stt_audio_ms: 3_600_000, cost_micro_usd: 123_215 });
    expect(one(db, 'SELECT * FROM usage_global_days')).toMatchObject({ day: '2026-12-04', stt_audio_ms: 3_600_000, cost_micro_usd: 123_215, sessions: 1 });
  });

  it('post-meeting speaker pass: async price per hour, cost only (no audio minutes), free in mock mode', () => {
    const { db, ledger } = setup();
    const m = ledger.meter('s1', 'u1', T0, true);
    m.addPostStt('stt-async-v6', 3_600_000); // one hour of async audio = $0.10
    m.addPostStt('stt-async-v6', 0);
    ledger.flush();
    expect(one(db, "SELECT * FROM usage_sessions WHERE session_id = 's1'")).toMatchObject({ stt_audio_ms: 0, cost_micro_usd: 100_000 });
    expect(one(db, "SELECT * FROM usage_user_days WHERE user_id = 'u1'")).toMatchObject({ stt_audio_ms: 0, cost_micro_usd: 100_000 });
    const mock = setup({ mock: true });
    mock.ledger.meter('s2', 'u1', T0, true).addPostStt('stt-async-v6', 3_600_000);
    mock.ledger.flush();
    expect(one(mock.db, "SELECT * FROM usage_sessions WHERE session_id = 's2'").cost_micro_usd).toBe(0);
  });

  it('adds deltas across flushes and counts the session once', () => {
    const { db, ledger } = setup();
    const m = ledger.meter('s1', 'u1', T0, true);
    m.addAudioMs(1000);
    ledger.flush();
    m.addAudioMs(2000);
    ledger.flush();
    ledger.flush();
    expect(one(db, 'SELECT * FROM usage_sessions')).toMatchObject({ stt_audio_ms: 3000 });
    expect(one(db, 'SELECT * FROM usage_global_days')).toMatchObject({ stt_audio_ms: 3000, sessions: 1 });
    expect(ledger.meter('s1', 'u1', T0)).toBe(m); // same object per id
  });

  it('does not count a restored meter as a new session', () => {
    const { db, ledger } = setup();
    ledger.meter('old', null, T0).addNotes('translation', 'claude-haiku-5-5', { inputTokens: 1, outputTokens: 1 });
    ledger.flush();
    expect(one(db, 'SELECT * FROM usage_global_days').sessions).toBe(0);
    expect(one(db, 'SELECT * FROM usage_sessions').user_id).toBeNull();
  });

  it('carries sub-micro-USD remainders instead of dropping them', () => {
    const { db, ledger } = setup();
    const m = ledger.meter('s1', null, T0, true);
    // 36 ms of audio at $0.12/h = 1.2 micro-USD; 10 calls must add up to 12, not 10
    for (let i = 0; i < 10; i++) m.addAudioMs(36);
    ledger.flush();
    expect(one(db, 'SELECT cost_micro_usd AS c FROM usage_sessions').c).toBe(12);
  });

  it('flags estimated translation tokens and uses the estimate', () => {
    const { db, ledger } = setup();
    const m = ledger.meter('s1', null, T0, true);
    const est = estimateTranslationUsage('Merhaba dünya', ['bir', 'iki'], 'Hello world');
    m.addTranslation('claude-haiku-5-5', null, est);
    ledger.flush();
    const row = one(db, 'SELECT * FROM usage_sessions');
    expect(row.translation_estimated).toBe(1);
    expect(row.translation_input_tokens).toBe(est.inputTokens);
    expect(est.inputTokens).toBe(150 + estimateTokens('Merhaba dünya') + 1 + 1);
    expect(estimateTokens('dünya')).toBe(Math.ceil(6 / 3));
    expect(est.outputTokens).toBe(4);
    expect(row.translation_calls).toBe(1);
  });

  it('prices an unknown model like the most expensive one and warns once', () => {
    const { db, ledger, logs } = setup();
    const m = ledger.meter('s1', null, T0, true);
    m.addNotes('final', 'claude-future-9', { inputTokens: 1000, outputTokens: 0 });
    m.addNotes('final', 'claude-future-9', { inputTokens: 1000, outputTokens: 0 });
    ledger.flush();
    expect(one(db, 'SELECT cost_micro_usd AS c FROM usage_sessions').c).toBe(2 * 1000 * 4);
    expect(logs.filter((l) => l.msg === 'usage price unknown claude-future-9')).toHaveLength(1);
  });

  it('costs nothing in mock mode but still records usage', () => {
    const { db, ledger } = setup({ mock: true });
    const m = ledger.meter('s1', null, T0, true);
    m.addAudioMs(3_600_000);
    m.addTranslation('claude-haiku-5-5', { inputTokens: 5, outputTokens: 5 }, { inputTokens: 1, outputTokens: 1 });
    ledger.flush();
    expect(one(db, 'SELECT * FROM usage_sessions')).toMatchObject({ cost_micro_usd: 0, stt_audio_ms: 3_600_000, translation_input_tokens: 5 });
  });

  it('todayCostUsd and userMinutesToday include pending deltas', () => {
    const { ledger } = setup();
    const m = ledger.meter('s1', 'u1', T0, true);
    m.addAudioMs(120_000);
    m.addNotes('final', 'claude-sonnet-5-5', { inputTokens: 500_000, outputTokens: 0 });
    expect(ledger.userMinutesToday('u1')).toBe(2);
    expect(ledger.userMinutesToday('u2')).toBe(0);
    expect(ledger.todayCostUsd()).toBeCloseTo(1.004, 6);
    ledger.flush();
    expect(ledger.userMinutesToday('u1')).toBe(2); // not doubled
    expect(ledger.todayCostUsd()).toBeCloseTo(1.004, 6);
  });

  it('splits a meeting across UTC midnight into two days', () => {
    const t = { v: Date.UTC(2026, 11, 4, 23, 59, 0) };
    const { db, ledger } = setup({ t });
    const m = ledger.meter('s1', 'u1', t.v, true);
    m.addAudioMs(30_000);
    t.v = Date.UTC(2026, 11, 5, 0, 0, 10);
    m.addAudioMs(20_000);
    expect(ledger.userMinutesToday('u1') * 60_000).toBe(20_000); // today = Dec 5 only
    ledger.flush();
    const days = db.prepare('SELECT day, stt_audio_ms FROM usage_user_days ORDER BY day').all().map((r) => ({ ...r }));
    expect(days).toEqual([{ day: '2026-12-04', stt_audio_ms: 30_000 }, { day: '2026-12-05', stt_audio_ms: 20_000 }]);
    expect(one(db, 'SELECT * FROM usage_sessions').day).toBe('2026-12-04'); // day of the start
    expect(db.prepare('SELECT day FROM usage_global_days ORDER BY day').all()).toHaveLength(2);
  });

  it('keeps today totals after a restart (new ledger on the same db)', () => {
    const a = setup();
    a.ledger.meter('s1', 'u1', T0, true).addAudioMs(600_000);
    a.ledger.close();
    const b = setup({ db: a.db });
    expect(b.ledger.userMinutesToday('u1')).toBe(10);
    expect(b.ledger.todayCostUsd()).toBeCloseTo(0.12 / 6, 6);
  });

  it('close flushes and is idempotent; start flushes on the interval', () => {
    const { db, t } = setup();
    let tick: (() => void) | null = null;
    const ledger = new UsageLedger({
      db, log: setup().logs as never, dailyCostLimitUsd: null, sttModel: 'stt-rt-v6',
      mock: { stt: false, translation: false, notes: false, liveNotes: false }, clock: { now: () => t.v },
      setInterval: ((fn: () => void, ms: number) => { expect(ms).toBe(USAGE_FLUSH_MS); tick = fn; return { unref() {} }; }) as never,
      clearInterval: (() => {}) as never,
    });
    ledger.start();
    ledger.meter('s1', null, t.v, true).addAudioMs(1000);
    tick!();
    expect(one(db, 'SELECT stt_audio_ms AS a FROM usage_sessions').a).toBe(1000);
    ledger.meter('s1', null, t.v).addAudioMs(500);
    ledger.close();
    ledger.close();
    expect(one(db, 'SELECT stt_audio_ms AS a FROM usage_sessions').a).toBe(1500);
  });

  it('recordsOf lists the user rows oldest first with cost in USD', () => {
    const { ledger, t } = setup();
    ledger.meter('b', 'u1', T0 + 1000, true).addAudioMs(60_000);
    ledger.meter('a', 'u1', T0, true).addNotes('final', 'claude-sonnet-5-5', { inputTokens: 10, outputTokens: 5 });
    ledger.meter('x', 'u2', T0, true).addAudioMs(1);
    void t;
    const rows = ledger.recordsOf('u1');
    expect(rows.map((r) => r.sessionId)).toEqual(['a', 'b']);
    expect(rows[0]).toEqual({
      sessionId: 'a', day: '2026-12-04', startedAt: new Date(T0).toISOString(), sttAudioMs: 0, translationInputTokens: 0,
      translationOutputTokens: 0, notesInputTokens: 10, notesOutputTokens: 5, estimatedCostUsd: 70 / 1e6,
    });
    expect(ledger.recordsOf('nobody')).toEqual([]);
  });

  it('prunes sessions and user days older than 400 days, keeps global days', () => {
    const t = { v: T0 };
    const { db, ledger } = setup({ t });
    const old = T0 - (USAGE_RETENTION_DAYS + 1) * DAY;
    const edge = T0 - USAGE_RETENTION_DAYS * DAY;
    db.prepare("INSERT INTO usage_sessions (session_id, user_id, day, started_at_ms, updated_at_ms, stt_model) VALUES ('old', 'u1', ?, ?, 1, 'm')").run(utcDay(old), old);
    db.prepare("INSERT INTO usage_sessions (session_id, user_id, day, started_at_ms, updated_at_ms, stt_model) VALUES ('edge', 'u1', ?, ?, 1, 'm')").run(utcDay(edge), edge);
    db.prepare("INSERT INTO usage_user_days (user_id, day) VALUES ('u1', ?)").run(utcDay(old));
    db.prepare("INSERT INTO usage_user_days (user_id, day) VALUES ('u1', ?)").run(utcDay(edge));
    db.prepare('INSERT INTO usage_global_days (day) VALUES (?)').run(utcDay(old));
    expect(ledger.prune()).toBe(2);
    expect(db.prepare('SELECT session_id FROM usage_sessions').all().map((r) => r.session_id)).toEqual(['edge']);
    expect(db.prepare('SELECT day FROM usage_user_days').all().map((r) => r.day)).toEqual([utcDay(edge)]);
    expect(one(db, 'SELECT COUNT(*) AS n FROM usage_global_days').n).toBe(1);
  });

  it('releases meters after the next flush', () => {
    const { db, ledger } = setup();
    const m = ledger.meter('s1', null, T0, true);
    m.addAudioMs(10);
    ledger.release('s1');
    ledger.flush();
    expect(ledger.meter('s1', null, T0)).not.toBe(m);
    expect(one(db, 'SELECT stt_audio_ms AS a FROM usage_sessions').a).toBe(10);
  });

  it('msUntilUtcMidnight', () => {
    expect(msUntilUtcMidnight(Date.UTC(2026, 11, 4, 23, 0, 0))).toBe(3_600_000);
    expect(msUntilUtcMidnight(Date.UTC(2026, 11, 5, 0, 0, 0))).toBe(DAY);
  });

  describe('deleted accounts (K1)', () => {
    const deleteUser = (db: DatabaseSync, id: string) => db.prepare('DELETE FROM users WHERE id = ?').run(id);

    it('forgetUser flushes first, then later deltas are written as anonymous', () => {
      const { db, ledger } = setup();
      const m = ledger.meter('s1', 'u1', T0, true);
      m.addAudioMs(1000);
      ledger.forgetUser('u1');
      expect(one(db, 'SELECT * FROM usage_user_days')).toMatchObject({ user_id: 'u1', stt_audio_ms: 1000 });
      deleteUser(db, 'u1');
      m.addAudioMs(500);
      ledger.flush();
      expect(one(db, 'SELECT user_id, stt_audio_ms AS a FROM usage_sessions')).toMatchObject({ user_id: null, a: 1500 });
      expect(one(db, 'SELECT stt_audio_ms AS a FROM usage_global_days').a).toBe(1500);
      expect(ledger.userMinutesToday('u1')).toBe(0);
    });

    it('a meter that still names a deleted user never blocks the flush of others (guarded SQL)', () => {
      const { db, ledger, logs } = setup();
      ledger.meter('gone', 'u1', T0, true).addAudioMs(1000);
      ledger.meter('other', 'u2', T0, true).addAudioMs(2000);
      deleteUser(db, 'u1'); // without forgetUser: the guard must hold
      ledger.flush();
      ledger.flush();
      expect(one(db, "SELECT user_id FROM usage_sessions WHERE session_id = 'gone'").user_id).toBeNull();
      expect(one(db, "SELECT stt_audio_ms AS a FROM usage_sessions WHERE session_id = 'other'").a).toBe(2000);
      expect(db.prepare('SELECT user_id FROM usage_user_days').all().map((r) => r.user_id)).toEqual(['u2']);
      expect(one(db, 'SELECT stt_audio_ms AS a, sessions FROM usage_global_days')).toMatchObject({ a: 3000, sessions: 2 });
      expect(logs.filter((l) => l.level === 'warn')).toHaveLength(0);
    });

    it('a record that fails alone is skipped, the rest and the global day are still written', () => {
      const { db, ledger } = setup();
      db.exec('CREATE TRIGGER boom BEFORE INSERT ON usage_sessions WHEN NEW.session_id = \'bad\' BEGIN SELECT RAISE(ABORT, \'boom\'); END');
      ledger.meter('bad', 'u1', T0, true).addAudioMs(1000);
      ledger.meter('good', 'u2', T0, true).addAudioMs(2000);
      expect(() => ledger.flush()).not.toThrow();
      expect(db.prepare('SELECT session_id FROM usage_sessions').all().map((r) => r.session_id)).toEqual(['good']);
      expect(one(db, 'SELECT stt_audio_ms AS a FROM usage_global_days').a).toBe(3000);
      ledger.meter('good', 'u2', T0).addAudioMs(1);
      ledger.flush();
      expect(one(db, "SELECT stt_audio_ms AS a FROM usage_sessions WHERE session_id = 'good'").a).toBe(2001);
    });
  });

  describe('estimates for unreported notes calls (m1)', () => {
    it('uses the estimate and flags the row when the call reported nothing', () => {
      const { db, ledger } = setup();
      const m = ledger.meter('s1', null, T0, true);
      m.addNotes('final', 'claude-sonnet-5-5', null, { inputTokens: 1000, outputTokens: 0 });
      ledger.flush();
      expect(one(db, 'SELECT * FROM usage_sessions')).toMatchObject({ notes_final_calls: 1, notes_input_tokens: 1000, translation_estimated: 1, cost_micro_usd: 2000 });
    });
  });

  describe('alerts', () => {
    it('logs the 80% warn and the 100% error once per UTC day', () => {
      const t = { v: T0 };
      const { ledger, logs } = setup({ limit: 10, t });
      const m = ledger.meter('s1', null, T0, true);
      m.addNotes('final', 'claude-sonnet-5-5', { inputTokens: 4_000_000, outputTokens: 0 }); // $8
      expect(ledger.costLimitReached()).toBe(false);
      ledger.flush();
      expect(logs.filter((l) => l.msg === 'daily cost at 80%')).toHaveLength(1);
      expect(logs.find((l) => l.msg === 'daily cost at 80%')!.fields).toEqual({ day: '2026-12-04', estimateUsd: 8, limitUsd: 10 });
      m.addNotes('final', 'claude-sonnet-5-5', { inputTokens: 1_000_000, outputTokens: 0 }); // $10
      for (let i = 0; i < 5; i++) expect(ledger.costLimitReached()).toBe(true);
      ledger.flush();
      expect(logs.filter((l) => l.level === 'error' && l.msg === 'daily cost limit reached')).toHaveLength(1);
      expect(logs.filter((l) => l.msg === 'daily cost at 80%')).toHaveLength(1);
      // next day: fresh totals, nothing refused, alerts can fire again
      t.v += DAY;
      expect(ledger.costLimitReached()).toBe(false);
      expect(ledger.costSnapshot()).toMatchObject({ day: '2026-12-05', estimateUsd: 0, limitUsd: 10, limitReached: false });
      m.addNotes('final', 'claude-sonnet-5-5', { inputTokens: 5_000_000, outputTokens: 0 });
      expect(ledger.costLimitReached()).toBe(true);
      expect(logs.filter((l) => l.level === 'error')).toHaveLength(2);
    });

    it('is off without a limit', () => {
      const { ledger, logs } = setup({ limit: null });
      ledger.meter('s1', null, T0, true).addNotes('final', 'claude-opus-5-5', { inputTokens: 99_000_000, outputTokens: 0 });
      expect(ledger.costLimitReached()).toBe(false);
      ledger.flush();
      expect(logs.filter((l) => l.level === 'error' || l.msg.includes('80%'))).toHaveLength(0);
      expect(ledger.costSnapshot().limitUsd).toBeNull();
    });
  });
});
