import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createLogger } from '../src/log';
import { bootUsage, audio, speak, startSession, type UsageApp } from './helpers/usage-app';
import { tick } from './helpers/fakes';

const apps: UsageApp[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) await a.app.close();
});
async function boot(opts: Parameters<typeof bootUsage>[0] = {}): Promise<UsageApp> {
  const h = await bootUsage({ real: true, ...opts });
  apps.push(h);
  return h;
}
function rows(h: UsageApp, sql: string): Array<Record<string, unknown>> {
  h.app.context.usage.flush();
  const db = new DatabaseSync(h.app.config.databasePath);
  try {
    return db.prepare(sql).all().map((r) => ({ ...r }));
  } finally {
    db.close();
  }
}
const session = (h: UsageApp, id: string) => rows(h, `SELECT * FROM usage_sessions WHERE session_id = '${id}'`)[0]!;

describe('usage recording', () => {
  it('records audio per frame (32 bytes per ms) for the owner', async () => {
    const h = await boot();
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(100));
    a.session.writeAudio(audio(250));
    expect(session(h, a.session.id)).toMatchObject({ user_id: h.accounts.ana!.user.id, stt_audio_ms: 350, stt_model: 'stt-rt-v6', day: '2026-12-04' });
    expect(rows(h, 'SELECT * FROM usage_user_days')[0]).toMatchObject({ stt_audio_ms: 350, cost_micro_usd: 350 }); // 1 micro-USD / ms
    expect(rows(h, 'SELECT * FROM usage_global_days')[0]).toMatchObject({ stt_audio_ms: 350, sessions: 1 });
  });

  it('does not record audio of a session that is not active', async () => {
    const h = await boot();
    const a = await startSession(h, null);
    await a.session.end('user');
    a.session.writeAudio(audio(1000));
    expect(session(h, a.session.id).stt_audio_ms).toBe(0);
  });

  it('records reported translation tokens when the translator calls onUsage', async () => {
    const h = await boot();
    h.translator.reportUsage = { inputTokens: 12, outputTokens: 7 };
    const a = await startSession(h, h.accounts.ana!);
    await speak(h, a.sink);
    await speak(h, a.sink, 'Ikinci cumle', 2000);
    expect(session(h, a.session.id)).toMatchObject({ translation_calls: 2, translation_input_tokens: 24, translation_output_tokens: 14, translation_estimated: 0 });
  });

  it('falls back to the estimate and flags it when the translator reports nothing', async () => {
    const h = await boot();
    const a = await startSession(h, h.accounts.ana!);
    await speak(h, a.sink, 'Merhaba dunya'); // 13 bytes -> 5 tokens; output "[en] Merhaba dunya" 18 bytes -> 6
    expect(session(h, a.session.id)).toMatchObject({
      translation_calls: 1, translation_input_tokens: 150 + 5, translation_output_tokens: 6, translation_estimated: 1,
    });
  });

  it('records final notes, and notes work after the meeting ended (regenerate)', async () => {
    const h = await boot();
    const a = await startSession(h, h.accounts.ana!);
    await speak(h, a.sink);
    await a.session.end('user');
    await a.session.settled();
    expect(session(h, a.session.id)).toMatchObject({ notes_final_calls: 1, notes_input_tokens: 100, notes_output_tokens: 10 });
    expect(await h.app.context.sessions.regenerateNotes(a.session.id)).toBe('started');
    for (let i = 0; i < 100 && h.notes.calls.length < 2; i++) await tick(5);
    await a.session.settled();
    await tick(20);
    expect(session(h, a.session.id)).toMatchObject({ notes_final_calls: 2, notes_input_tokens: 200 });
  });

  it('records notes calls of a session restored from disk after a restart (owner kept, not counted as a new session)', async () => {
    const first = await boot();
    const a = await startSession(first, first.accounts.ana!);
    await speak(first, a.sink);
    await a.session.end('user');
    await a.session.settled();
    first.app.context.usage.flush();
    const dataDir = first.dataDir;
    const id = a.session.id;
    await first.app.close();
    apps.length = 0;
    const second = await boot({ dataDir, accounts: false });
    expect(await second.app.context.sessions.regenerateNotes(id)).toBe('started');
    for (let i = 0; i < 100 && second.notes.calls.length < 1; i++) await tick(5);
    await tick(50);
    const row = session(second, id);
    expect(row).toMatchObject({ notes_final_calls: 2, user_id: first.accounts.ana!.user.id });
    expect(rows(second, 'SELECT sessions FROM usage_global_days')[0]).toMatchObject({ sessions: 1 });
  });

  it('records notes translations', async () => {
    const h = await boot();
    const a = await startSession(h, h.accounts.ana!, { notesLanguages: ['tr', 'en'] });
    await speak(h, a.sink);
    await a.session.end('user');
    await a.session.settled();
    for (let i = 0; i < 100 && session(h, a.session.id).notes_translation_calls === 0; i++) await tick(10);
    expect(session(h, a.session.id)).toMatchObject({ notes_final_calls: 1, notes_translation_calls: 1 });
  });

  it('adds the numbers to the end-of-session log line and never logs text', async () => {
    const lines: string[] = [];
    const h = await boot({ logger: createLogger({ level: 'info', sink: (l) => lines.push(l) }) });
    h.translator.reportUsage = { inputTokens: 10, outputTokens: 5 };
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(2000));
    await speak(h, a.sink, 'Cok ozel cumle');
    await a.session.end('user');
    await a.session.settled();
    const ended = lines.map((l) => JSON.parse(l) as Record<string, unknown>).find((l) => l.msg === 'session ended')!;
    expect(ended).toMatchObject({ sttAudioMs: 2000, translationTokens: 15 });
    expect(ended.costUsd).toBeCloseTo(0.002 + 0.01 + 0.01, 6); // 2000 µ + 10*1000 + 5*2000 µ
    expect(lines.join('\n')).not.toContain('Cok ozel cumle');
  });

  it('costs nothing for services in mock mode but still counts usage', async () => {
    const h = await boot({ real: false });
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(5000));
    expect(session(h, a.session.id)).toMatchObject({ stt_audio_ms: 5000, cost_micro_usd: 0 });
  });

  it('keeps the usage row when the meeting is deleted and flushes on close', async () => {
    const h = await boot();
    const a = await startSession(h, h.accounts.ana!);
    a.session.writeAudio(audio(1000));
    await a.session.end('user');
    await a.session.settled();
    const db = h.app.config.databasePath;
    await h.app.close();
    apps.length = 0;
    const raw = new DatabaseSync(db);
    expect(Number(raw.prepare('SELECT stt_audio_ms AS a FROM usage_sessions').get()!.a)).toBe(1000);
    raw.prepare('DELETE FROM sessions WHERE id = ?').run(a.session.id);
    expect(Number(raw.prepare('SELECT COUNT(*) AS n FROM usage_sessions').get()!.n)).toBe(1);
    raw.close();
  });
});

describe('metrics hooks', () => {
  it('counts starts, ends, resumes, pipeline samples, translations and notes calls', async () => {
    const h = await boot();
    const a = await startSession(h, h.accounts.ana!);
    await speak(h, a.sink);
    a.session.detach(a.sink);
    const { CapturingSink } = await import('./helpers/fakes');
    h.app.context.sessions.resume(a.session.id, a.session.resumeToken, new CapturingSink());
    await a.session.end('user');
    await a.session.settled();
    const m = h.app.context.metrics.snapshot();
    expect(m.sessions).toMatchObject({ startedTotal: 1, resumedTotal: 1, endedTotal: { user: 1 }, active: 0 });
    expect(m.pipelineMs.samples).toBe(1);
    expect(m.translation).toEqual({ doneTotal: 1, failedTotal: 0 });
    expect(m.notes.callsTotal.final).toBe(1);
  });

  it('counts failed translations with their error code and notes failures', async () => {
    const h = await boot();
    h.translator.translate = async () => {
      throw Object.assign(new Error('x'), { code: 'TRANSLATION_FAILED', retryable: true });
    };
    h.notes.impl = async () => {
      throw Object.assign(new Error('x'), { code: 'NOTES_FAILED', retryable: true });
    };
    const a = await startSession(h, h.accounts.ana!);
    h.stt.current.final('Merhaba', 'tr', 0, 1000);
    await tick(50);
    await a.session.end('user');
    await a.session.settled();
    const m = h.app.context.metrics.snapshot();
    expect(m.translation.failedTotal).toBe(1);
    expect(m.errorsTotal.TRANSLATION_FAILED).toBe(1);
    expect(m.notes.failedTotal).toBeGreaterThanOrEqual(1);
    expect(m.errorsTotal.NOTES_FAILED).toBeGreaterThanOrEqual(1);
  });

  it('counts STT reconnects and down', async () => {
    const h = await boot();
    await startSession(h, null);
    h.stt.current.drop(true);
    await tick(20);
    expect(h.app.context.metrics.snapshot().stt.reconnectsTotal).toBeGreaterThanOrEqual(1);
  });
});
