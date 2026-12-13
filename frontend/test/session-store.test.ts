import { describe, expect, it } from 'vitest';
import type { ServerMessage, Speaker } from '@p01/shared';
import {
  canRetryTranslation,
  formatClock,
  initialSessionState,
  sessionReducer,
  type SessionAction,
  type SessionViewState,
} from '../src/state/session-store';
import { downloads, mockServices, segment, services, sessionConfig, startedMessage, notes, notesEn, liveNotes, readyInfo, pendingInfo, bothInfo, speaker } from './fixtures';

function run(actions: SessionAction[], from: SessionViewState = initialSessionState): SessionViewState {
  return actions.reduce(sessionReducer, from);
}

const live = (extra: SessionAction[] = []) => run([startedMessage, ...extra]);

const partial = (revision: number, text: string, segmentId = 'seg-000001'): ServerMessage => ({
  type: 'transcript.partial',
  segmentId,
  revision,
  text,
  language: 'tr',
  startMs: 0,
});

const final = (index: number, over = {}): ServerMessage => ({
  type: 'transcript.final',
  segment: segment(index, over),
});

const err = (code: string, retryable = true) => ({
  code: code as never,
  message: `msg ${code}`,
  retryable,
});

describe('session.started / lifecycle', () => {
  it('initialises the live state', () => {
    const s = sessionReducer(initialSessionState, startedMessage);
    expect(s.phase).toBe('live');
    expect(s.sessionId).toBe('s1');
    expect(s.downloads).toEqual(downloads);
    expect(s.services).toEqual(services);
    expect(s.segments).toEqual([]);
  });

  it('local/start resets everything and enters "starting"', () => {
    const s = run([{ type: 'local/start' }], live([final(0)]));
    expect(s).toEqual({ ...initialSessionState, phase: 'starting', connection: 'connecting' });
  });

  it('local/ending only applies while live', () => {
    expect(run([{ type: 'local/ending' }], live()).phase).toBe('ending');
    expect(run([{ type: 'local/ending' }]).phase).toBe('idle');
  });
});

describe('status', () => {
  const status = (over: Partial<Extract<ServerMessage, { type: 'status' }>> = {}): ServerMessage => ({
    type: 'status',
    sessionId: 's1',
    state: 'active',
    stt: 'connected',
    translation: 'ok',
    liveNotes: 'ok',
    services,
    ...over,
  });

  it('stores stt / translation health and services (mock badge source)', () => {
    const s = live([status({ stt: 'reconnecting', translation: 'degraded', services: mockServices })]);
    expect(s.stt).toBe('reconnecting');
    expect(s.translationHealth).toBe('degraded');
    expect(s.services).toEqual(mockServices);
  });

  it('stores the live notes health', () => {
    expect(live([status({ liveNotes: 'degraded' })]).liveNotesHealth).toBe('degraded');
    expect(live([status({ liveNotes: 'off' })]).liveNotesHealth).toBe('off');
  });

  it('moves to "ending" when the server says so', () => {
    expect(live([status({ state: 'ending' })]).phase).toBe('ending');
  });

  it('clears stale STT / translation trouble notices when healthy again', () => {
    const s = live([
      { type: 'error', fatal: false, error: err('STT_UNAVAILABLE') },
      { type: 'error', fatal: false, error: err('TRANSLATION_TIMEOUT') },
      { type: 'error', fatal: false, error: err('STORAGE_FAILED') },
      status({ stt: 'connected', translation: 'ok' }),
    ]);
    expect(s.notices.map((n) => n.code)).toEqual(['STORAGE_FAILED']);
  });

  it('keeps notices while services are still unhealthy', () => {
    const s = live([
      { type: 'error', fatal: false, error: err('STT_UNAVAILABLE') },
      status({ stt: 'down', translation: 'degraded' }),
    ]);
    expect(s.notices.map((n) => n.code)).toEqual(['STT_UNAVAILABLE']);
  });
});

describe('transcript.partial', () => {
  it('shows the newest revision and ignores stale ones', () => {
    let s = live([partial(1, 'Mer'), partial(3, 'Merhaba ben'), partial(2, 'Merhaba')]);
    expect(s.partial?.text).toBe('Merhaba ben');
    s = sessionReducer(s, partial(3, 'dup'));
    expect(s.partial?.text).toBe('Merhaba ben');
  });

  it('an empty partial removes it, and older revisions stay ignored afterwards', () => {
    let s = live([partial(1, 'Mer'), partial(2, '')]);
    expect(s.partial).toBeNull();
    s = sessionReducer(s, partial(1, 'stale'));
    expect(s.partial).toBeNull();
    s = sessionReducer(s, partial(3, 'Merhaba'));
    expect(s.partial?.text).toBe('Merhaba');
  });

  it('a new segment id starts at any revision', () => {
    const s = live([partial(5, 'one', 'seg-000001'), partial(1, 'two', 'seg-000002')]);
    expect(s.partial?.segmentId).toBe('seg-000002');
  });

  it('ignores partials of segments that are already final', () => {
    const s = live([final(0), partial(9, 'late', 'seg-000001')]);
    expect(s.partial).toBeNull();
  });
});

describe('transcript.final', () => {
  it('clears the matching partial and adds the segment', () => {
    const s = live([partial(2, 'sentence 0'), final(0)]);
    expect(s.partial).toBeNull();
    expect(s.segments.map((x) => x.id)).toEqual(['seg-000001']);
    expect(s.segments[0]?.translation?.status).toBe('pending');
  });

  it('keeps a partial that belongs to the next segment', () => {
    const s = live([partial(1, 'next', 'seg-000002'), final(0)]);
    expect(s.partial?.segmentId).toBe('seg-000002');
  });

  it('orders by index even when delivered out of order', () => {
    const s = live([final(2), final(0), final(1)]);
    expect(s.segments.map((x) => x.index)).toEqual([0, 1, 2]);
  });

  it('is idempotent and keeps an already advanced translation', () => {
    const s = live([
      final(0),
      { type: 'translation.final', segmentId: 'seg-000001', language: 'en', text: 'Hello', translationMs: 1, pipelineMs: 2 },
      final(0),
    ]);
    expect(s.segments).toHaveLength(1);
    expect(s.segments[0]?.translation).toMatchObject({ status: 'done', text: 'Hello' });
  });

  it('supports skipped translations', () => {
    const s = live([final(0, { translation: { status: 'skipped', language: 'en', text: null } })]);
    expect(s.segments[0]?.translation?.status).toBe('skipped');
  });

  it('drops the draft of the finalized segment', () => {
    const s = run([
      { ...startedMessage, config: { ...sessionConfig, translatePartials: true } },
      partial(1, 'Merhaba'),
      { type: 'translation.draft', segmentId: 'seg-000001', revision: 1, language: 'en', text: 'Hello' },
      final(0),
    ]);
    expect(s.draft).toBeNull();
  });
});

describe('translation.*', () => {
  const tp = (text: string): ServerMessage => ({ type: 'translation.partial', segmentId: 'seg-000001', language: 'en', text });
  const tf = (text: string): ServerMessage => ({
    type: 'translation.final',
    segmentId: 'seg-000001',
    language: 'en',
    text,
    translationMs: 400,
    pipelineMs: 1800,
  });

  it('partial -> streaming with full text so far, final -> done', () => {
    let s = live([final(0), tp('Hel')]);
    expect(s.segments[0]?.translation).toEqual({ status: 'streaming', language: 'en', text: 'Hel' });
    s = sessionReducer(s, tp('Hello wor'));
    expect(s.segments[0]?.translation?.text).toBe('Hello wor');
    s = sessionReducer(s, tf('Hello world'));
    expect(s.segments[0]?.translation).toEqual({ status: 'done', language: 'en', text: 'Hello world' });
    expect(s.lastPipelineMs).toBe(1800);
  });

  it('a late partial never overwrites a done translation', () => {
    const s = live([final(0), tf('Hello world'), tp('Hel')]);
    expect(s.segments[0]?.translation?.text).toBe('Hello world');
  });

  it('works out of order across segments', () => {
    const s = live([
      final(0),
      final(1),
      { type: 'translation.final', segmentId: 'seg-000002', language: 'en', text: 'two', translationMs: 1, pipelineMs: 1 },
      tf('one'),
    ]);
    expect(s.segments.map((x) => x.translation?.text)).toEqual(['one', 'two']);
  });

  it('failed keeps the original, stores the error and allows retry', () => {
    const error = err('TRANSLATION_TIMEOUT');
    let s = live([final(0), { type: 'translation.failed', segmentId: 'seg-000001', error }]);
    const seg = s.segments[0];
    expect(seg?.text).toBe('sentence 0');
    expect(seg?.translation).toEqual({ status: 'failed', language: 'en', text: null, error });
    expect(seg && canRetryTranslation(seg)).toBe(true);
    s = sessionReducer(s, { type: 'local/translation-retrying', segmentId: 'seg-000001' });
    expect(s.segments[0]?.translation).toEqual({ status: 'pending', language: 'en', text: null });
  });

  it('refusals and non-retryable failures offer no retry', () => {
    const s = live([
      final(0),
      { type: 'translation.failed', segmentId: 'seg-000001', error: err('TRANSLATION_REFUSED', false) },
    ]);
    expect(s.segments[0] && canRetryTranslation(s.segments[0])).toBe(false);
  });

  it('retrying only touches failed translations', () => {
    const s = live([final(0), { type: 'local/translation-retrying', segmentId: 'seg-000001' }]);
    expect(s.segments[0]?.translation?.status).toBe('pending');
    const same = sessionReducer(s, { type: 'local/translation-retrying', segmentId: 'nope' });
    expect(same).toBe(s);
  });

  it('ignores updates for unknown segments', () => {
    const s = live([tf('orphan')]);
    expect(s.segments).toEqual([]);
  });
});

describe('translation.draft', () => {
  const draft = (revision: number): ServerMessage => ({
    type: 'translation.draft',
    segmentId: 'seg-000001',
    revision,
    language: 'en',
    text: 'Hello (draft)',
  });

  it('is shown for the open partial', () => {
    const s = live([partial(2, 'Merhaba'), draft(2)]);
    expect(s.draft).toMatchObject({ text: 'Hello (draft)', revision: 2 });
  });

  it('is ignored when older than the shown partial or without a partial', () => {
    expect(live([partial(3, 'Merhaba'), draft(2)]).draft).toBeNull();
    expect(live([draft(1)]).draft).toBeNull();
  });

  it('survives newer partials of the same segment, is dropped when the partial is removed', () => {
    let s = live([partial(2, 'Merhaba'), draft(2), partial(3, 'Merhaba dünya')]);
    expect(s.draft).not.toBeNull();
    s = sessionReducer(s, partial(4, ''));
    expect(s.draft).toBeNull();
  });
});

describe('session.snapshot', () => {
  it('replaces transcript state but keeps client-only gaps and notices', () => {
    const before = live([
      final(5),
      partial(1, 'old', 'seg-000007'),
      { type: 'local/audio-gap', durationMs: 4000 },
      { type: 'local/notice', error: err('AUDIO_BUFFER_OVERFLOW'), fatal: false },
    ]);
    const s = sessionReducer(before, {
      type: 'session.snapshot',
      sessionId: 's1',
      state: 'active',
      config: sessionConfig,
      startedAt: startedMessage.startedAt,
      segments: [segment(1), segment(0)],
      partial: { segmentId: 'seg-000003', revision: 4, text: 'open', language: 'tr', startMs: 9000 },
      notes: { variants: [] },
      liveNotes: null,
      finalNotes: [],
      services,
      downloads,
    });
    expect(s.segments.map((x) => x.index)).toEqual([0, 1]);
    expect(s.partial?.segmentId).toBe('seg-000003');
    expect(s.gaps).toHaveLength(1);
    expect(s.notices.map((n) => n.code)).toEqual(['AUDIO_BUFFER_OVERFLOW']);
    expect(s.phase).toBe('live');
  });

  it('maps server state to phase and drops CONNECTION_LOST', () => {
    const base = run([{ type: 'local/notice', error: err('CONNECTION_LOST'), fatal: false }]);
    const snap = (state: 'ending' | 'ended'): ServerMessage => ({
      type: 'session.snapshot',
      sessionId: 's1',
      state,
      config: sessionConfig,
      startedAt: startedMessage.startedAt,
      segments: [],
      partial: null,
      notes: pendingInfo,
      liveNotes: null,
      finalNotes: [],
      services,
      downloads,
    });
    expect(sessionReducer(base, snap('ending')).phase).toBe('ending');
    const ended = sessionReducer(base, snap('ended'));
    expect(ended.phase).toBe('ended');
    expect(ended.notices).toEqual([]);
    expect(ended.notes).toEqual(pendingInfo);
  });
});

describe('error', () => {
  it('non-fatal errors become notices, one per code', () => {
    const s = live([
      { type: 'error', fatal: false, error: err('STORAGE_FAILED') },
      { type: 'error', fatal: false, error: { ...err('STORAGE_FAILED'), message: 'newer' } },
    ]);
    expect(s.notices).toHaveLength(1);
    expect(s.notices[0]?.error.message).toBe('newer');
    expect(s.phase).toBe('live');
  });

  it('fatal errors fail the session but keep what was transcribed', () => {
    const s = live([final(0), { type: 'error', fatal: true, error: err('STT_AUTH_FAILED', false) }]);
    expect(s.phase).toBe('failed');
    expect(s.segments).toHaveLength(1);
    expect(s.downloads).toEqual(downloads);
    expect(s.notices[0]).toMatchObject({ code: 'STT_AUTH_FAILED', fatal: true });
  });

  it('a fatal error before the session started (start rejected) fails the start', () => {
    const s = run([{ type: 'local/start' }, { type: 'error', fatal: true, error: err('UNSUPPORTED_LANGUAGE', false) }]);
    expect(s.phase).toBe('failed');
  });

  it('INVALID_MESSAGE is not shown to users', () => {
    const s = live([{ type: 'error', fatal: false, error: err('INVALID_MESSAGE') }]);
    expect(s.notices).toEqual([]);
  });

  it('fatal errors after the session ended do not undo "ended"', () => {
    const s = live([
      { type: 'session.ended', sessionId: 's1', endedAt: 'x', durationMs: 1, segmentCount: 0, reason: 'user', downloads, notes: pendingInfo },
      { type: 'error', fatal: true, error: err('INTERNAL_ERROR', false) },
    ]);
    expect(s.phase).toBe('ended');
  });

  it('notices can be dismissed', () => {
    const s = live([
      { type: 'error', fatal: false, error: err('STORAGE_FAILED') },
      { type: 'local/dismiss', code: 'STORAGE_FAILED' },
    ]);
    expect(s.notices).toEqual([]);
  });
});

describe('session end and notes', () => {
  const ended: ServerMessage = {
    type: 'session.ended',
    sessionId: 's1',
    endedAt: '2026-11-20T15:00:00.000Z',
    durationMs: 3_600_000,
    segmentCount: 42,
    reason: 'user',
    downloads,
    notes: pendingInfo,
  };
  const status = (info = readyInfo): ServerMessage => ({ type: 'notes.status', sessionId: 's1', notes: info });
  const ready = (n = notes): ServerMessage => ({ type: 'notes.ready', sessionId: 's1', notes: n });

  it('session.ended clears partials and records the facts', () => {
    const s = live([partial(1, 'x'), ended]);
    expect(s.phase).toBe('ended');
    expect(s.partial).toBeNull();
    expect(s.ended).toMatchObject({ durationMs: 3_600_000, segmentCount: 42, reason: 'user' });
    expect(s.notes).toEqual(pendingInfo);
  });

  it('notes.live replaces the draft', () => {
    const s = live([
      { type: 'notes.live', sessionId: 's1', notes: liveNotes },
      { type: 'notes.live', sessionId: 's1', notes: { ...liveNotes, overview: 'newer' } },
    ]);
    expect(s.liveNotes?.overview).toBe('newer');
  });

  it('notes.ready stores the variant by language; notes.status replaces the info', () => {
    let s = live([ended, ready(), status()]);
    expect(s.finalNotes.tr?.title).toBe('Lansman planı');
    expect(s.notes).toEqual(readyInfo);
    s = run([ready(notesEn), status(bothInfo)], s);
    expect(Object.keys(s.finalNotes).sort()).toEqual(['en', 'tr']);
  });

  it('a variant that is no longer ready drops its text (regenerate) and keeps the draft', () => {
    let s = live([{ type: 'notes.live', sessionId: 's1', notes: liveNotes }, ended, ready(), status(), ready(notesEn), status(bothInfo)]);
    s = sessionReducer(s, status(pendingInfo));
    expect(s.finalNotes.tr).toBeUndefined();
    expect(s.finalNotes.en).toBeUndefined();
    expect(s.liveNotes).toEqual(liveNotes);
  });

  it('failed variants keep their error in the info', () => {
    const error = err('NOTES_TIMEOUT');
    const s = live([ended, status({ variants: [{ language: 'tr', origin: 'generated', status: 'failed', error }] })]);
    expect(s.notes?.variants[0]?.error?.code).toBe('NOTES_TIMEOUT');
  });

  it('local actions: regenerate marks every variant pending, a language request adds a pending variant', () => {
    let s = live([ended, ready(), ready(notesEn), status(bothInfo)]);
    s = sessionReducer(s, { type: 'local/notes-requested', scope: 'all', language: 'tr' });
    expect(s.notes?.variants.map((v) => v.status)).toEqual(['pending', 'pending']);
    expect(s.finalNotes).toEqual({});

    s = live([ended, ready(), status()]);
    s = sessionReducer(s, { type: 'local/notes-requested', scope: 'language', language: 'en' });
    expect(s.notes?.variants).toEqual([
      { language: 'tr', origin: 'generated', status: 'ready', error: null },
      { language: 'en', origin: 'translated', status: 'pending', error: null },
    ]);
    expect(s.finalNotes.tr).toBeDefined();
  });

  it('a late 202 body never downgrades a variant that is already ready', () => {
    let s = live([ended, ready(), status()]);
    s = sessionReducer(s, { type: 'local/notes-accepted', notes: pendingInfo });
    expect(s.notes?.variants[0]?.status).toBe('ready');
    expect(s.finalNotes.tr).toBeDefined();
  });

  it('local/notes-failed marks one variant failed and keeps the others', () => {
    let s = live([ended, ready(), ready(notesEn), status(bothInfo)]);
    s = sessionReducer(s, { type: 'local/notes-failed', language: 'en', error: err('NOTES_TRANSLATION_FAILED') });
    expect(s.notes?.variants.map((v) => v.status)).toEqual(['ready', 'failed']);
    expect(s.finalNotes.en).toBeUndefined();
    expect(s.finalNotes.tr).toBeDefined();
  });

  it('REST polling results replace the notes state and keep an existing draft when none is sent', () => {
    let s = live([{ type: 'notes.live', sessionId: 's1', notes: liveNotes }, ended]);
    s = sessionReducer(s, { type: 'local/notes-polled', response: { notes: bothInfo, finalNotes: [notes, notesEn], liveNotes: null } });
    expect(s.notes).toEqual(bothInfo);
    expect(Object.keys(s.finalNotes).sort()).toEqual(['en', 'tr']);
    expect(s.liveNotes).toEqual(liveNotes);
    s = sessionReducer(s, { type: 'local/notes-requested', scope: 'all', language: 'tr' });
    s = sessionReducer(s, { type: 'local/notes-accepted', notes: pendingInfo });
    expect(s.notes?.variants[0]?.status).toBe('pending');
    expect(s.finalNotes).toEqual({});
  });

  it('snapshot restores the notes state of a reconnected session', () => {
    const s = live([
      {
        type: 'session.snapshot',
        sessionId: 's1',
        state: 'ended',
        config: sessionConfig,
        startedAt: startedMessage.startedAt,
        segments: [],
        partial: null,
        notes: readyInfo,
        liveNotes,
        finalNotes: [notes],
        services,
        downloads,
      },
    ]);
    expect(s.notes).toEqual(readyInfo);
    expect(s.liveNotes).toEqual(liveNotes);
    expect(s.finalNotes.tr).toEqual(notes);
  });

  it('local/session-info (REST fallback) can finish the session', () => {
    const s = live([
      { type: 'local/session-info', info: {
        sessionId: 's1', state: 'ended', config: sessionConfig, startedAt: 'a', endedAt: 'b',
        durationMs: 5, segmentCount: 2, notes: readyInfo, downloads,
      } },
    ]);
    expect(s.phase).toBe('ended');
    expect(s.notes).toEqual(readyInfo);
    expect(s.ended?.segmentCount).toBe(2);
  });

  it('local/session-info adopts the identity of a session opened by URL', () => {
    const s = run([
      { type: 'local/session-info', info: {
        sessionId: 's9', state: 'ended', config: sessionConfig, startedAt: 'a', endedAt: 'b',
        durationMs: 5, segmentCount: 2, notes: readyInfo, downloads,
      } },
    ]);
    expect(s.sessionId).toBe('s9');
    expect(s.config).toEqual(sessionConfig);
    expect(s.startedAt).toBe('a');
    expect(s.connection).toBe('closed');
    expect(s.phase).toBe('ended');
  });

  it('pong is a no-op', () => {
    const s = live();
    expect(sessionReducer(s, { type: 'pong', t: 1, serverTime: 2 })).toBe(s);
  });
});

describe('client events', () => {
  it('tracks the connection and drops CONNECTION_LOST when reconnected', () => {
    let s = live([
      { type: 'local/connection', event: { state: 'reconnecting', attempt: 1 } },
      { type: 'local/notice', error: err('CONNECTION_LOST') },
    ]);
    expect(s.connection).toBe('reconnecting');
    s = sessionReducer(s, { type: 'local/connection', event: { state: 'connected', attempt: 0 } });
    expect(s.connection).toBe('connected');
    expect(s.notices).toEqual([]);
  });

  it('audio gap markers are placed after the last segment', () => {
    const s = live([{ type: 'local/audio-gap', durationMs: 3000 }, final(0), { type: 'local/audio-gap', durationMs: 12000 }]);
    expect(s.gaps.map((g) => [g.afterSegmentId, g.durationMs])).toEqual([
      [null, 3000],
      ['seg-000001', 12000],
    ]);
    expect(new Set(s.gaps.map((g) => g.id)).size).toBe(2);
  });

  it('a fatal local notice fails a running session but not an ended one', () => {
    expect(live([{ type: 'local/notice', error: err('CONNECTION_LOST'), fatal: true }]).phase).toBe('failed');
  });
});

describe('formatClock', () => {
  it('formats mm:ss and h:mm:ss', () => {
    expect(formatClock(0)).toBe('00:00');
    expect(formatClock(65_900)).toBe('01:05');
    expect(formatClock(3_725_000)).toBe('1:02:05');
    expect(formatClock(-5)).toBe('00:00');
  });
});

describe('speakers', () => {
  const update = (speakers: Speaker[], sessionId = 's1'): SessionAction => ({
    type: 'speakers.update',
    sessionId,
    speakers,
  });

  it('starts with no speakers and no stale hint', () => {
    expect(live().speakers).toEqual([]);
    expect(live().notesStale).toBe(false);
  });

  it('speakers.update replaces the whole list (a missing speaker is gone, not kept)', () => {
    let state = live([update([speaker(1), speaker(2)])]);
    expect(state.speakers.map((s) => s.id)).toEqual(['spk-1', 'spk-2']);

    const renamed = speaker(2, { displayName: 'Ayşe' });
    state = sessionReducer(state, update([speaker(1), renamed, speaker(3)]));
    expect(state.speakers).toEqual([speaker(1), renamed, speaker(3)]);

    state = sessionReducer(state, update([speaker(3)]));
    expect(state.speakers.map((s) => s.id)).toEqual(['spk-3']);
  });

  it('ignores a speakers.update for another session', () => {
    const state = live([update([speaker(1)])]);
    expect(sessionReducer(state, update([speaker(9)], 'other'))).toBe(state);
  });

  it('keeps a segment with an unknown speaker id as it is (nothing to resolve yet)', () => {
    const state = live([final(1, { speakerId: 'spk-7' })]);
    expect(state.segments[0]?.speakerId).toBe('spk-7');
    expect(state.speakers).toEqual([]);
  });

  it('a later update that introduces the speaker leaves the segments untouched', () => {
    const before = live([final(1, { speakerId: 'spk-1' })]);
    const after = sessionReducer(before, update([speaker(1)]));
    expect(after.segments).toBe(before.segments);
  });

  it('a snapshot carries the full speaker list and replaces the old one', () => {
    const snapshot = (speakers?: Speaker[]): ServerMessage =>
      ({
        type: 'session.snapshot',
        sessionId: 's1',
        state: 'active',
        config: sessionConfig,
        startedAt: startedMessage.startedAt,
        services,
        downloads,
        segments: [segment(1, { speakerId: 'spk-2' })],
        partial: null,
        notes: pendingInfo,
        liveNotes: null,
        finalNotes: [],
        speakers,
      }) as ServerMessage;
    let state = live([update([speaker(1)])]);
    state = sessionReducer(state, snapshot([speaker(1, { mergedInto: 'spk-2' }), speaker(2)]));
    expect(state.speakers.map((s) => s.id)).toEqual(['spk-1', 'spk-2']);
    expect(state.segments[0]?.speakerId).toBe('spk-2');
    // a v2-style snapshot (no field) means no speakers
    expect(sessionReducer(state, snapshot(undefined)).speakers).toEqual([]);
  });

  it('REST answers replace the list and set the stale hint; regenerating clears it', () => {
    let state = live([update([speaker(1)])]);
    state = sessionReducer(state, {
      type: 'local/speakers-changed',
      sessionId: 's1',
      speakers: [speaker(1, { displayName: 'Ayşe' })],
      notesStale: true,
    });
    expect(state.speakers[0]?.displayName).toBe('Ayşe');
    expect(state.notesStale).toBe(true);

    // speakers-loaded only applies to a reopened (not running) meeting
    state = sessionReducer({ ...state, phase: 'ended' }, { type: 'local/speakers-loaded', sessionId: 's1', speakers: [speaker(1), speaker(2)] });
    expect(state.speakers).toHaveLength(2);
    expect(state.notesStale).toBe(true); // loading does not change it

    state = sessionReducer(state, { type: 'local/notes-requested', scope: 'all', language: 'tr' });
    expect(state.notesStale).toBe(false);
  });

  it('a new meeting starts clean', () => {
    const state = live([update([speaker(1)])]);
    expect(run([{ type: 'local/reset' }], state).speakers).toEqual([]);
    expect(run([startedMessage], state).speakers).toEqual([]);
  });
});

describe('REST loads of a reopened meeting', () => {
  const ended = { ...initialSessionState, sessionId: 's1', phase: 'ended' as const };
  const rows = [segment(1), segment(0)];

  it('applies rows and speakers to the ended session, sorted', () => {
    let state = sessionReducer(ended, { type: 'local/segments-loaded', sessionId: 's1', segments: rows });
    expect(state.segments.map((x) => x.index)).toEqual([0, 1]);
    state = sessionReducer(state, { type: 'local/speakers-loaded', sessionId: 's1', speakers: [speaker(1)] });
    expect(state.speakers).toHaveLength(1);
  });

  it.each(['starting', 'live', 'ending'] as const)('ignores them while the phase is %s', (phase) => {
    const busy = { ...ended, phase };
    expect(sessionReducer(busy, { type: 'local/segments-loaded', sessionId: 's1', segments: rows })).toBe(busy);
    expect(sessionReducer(busy, { type: 'local/speakers-loaded', sessionId: 's1', speakers: [speaker(1)] })).toBe(busy);
  });

  it('ignores them without a session id or for another session', () => {
    const empty = { ...initialSessionState, phase: 'starting' as const };
    expect(sessionReducer(empty, { type: 'local/segments-loaded', sessionId: 's1', segments: rows })).toBe(empty);
    expect(sessionReducer(ended, { type: 'local/segments-loaded', sessionId: 's2', segments: rows })).toBe(ended);
    expect(sessionReducer(ended, { type: 'local/speakers-loaded', sessionId: 's2', speakers: [speaker(1)] })).toBe(ended);
  });
});

