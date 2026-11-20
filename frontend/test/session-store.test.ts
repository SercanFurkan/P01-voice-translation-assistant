import { describe, expect, it } from 'vitest';
import type { ServerMessage } from '@p01/shared';
import {
  canRetryTranslation,
  formatClock,
  initialSessionState,
  sessionReducer,
  type SessionAction,
  type SessionViewState,
} from '../src/state/session-store';
import { downloads, mockServices, segment, services, sessionConfig, startedMessage, summary } from './fixtures';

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
    services,
    ...over,
  });

  it('stores stt / translation health and services (mock badge source)', () => {
    const s = live([status({ stt: 'reconnecting', translation: 'degraded', services: mockServices })]);
    expect(s.stt).toBe('reconnecting');
    expect(s.translationHealth).toBe('degraded');
    expect(s.services).toEqual(mockServices);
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
      summaryStatus: 'not_started',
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
      summaryStatus: 'pending',
      services,
      downloads,
    });
    expect(sessionReducer(base, snap('ending')).phase).toBe('ending');
    const ended = sessionReducer(base, snap('ended'));
    expect(ended.phase).toBe('ended');
    expect(ended.notices).toEqual([]);
    expect(ended.summaryStatus).toBe('pending');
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
      { type: 'session.ended', sessionId: 's1', endedAt: 'x', durationMs: 1, segmentCount: 0, reason: 'user', downloads, summaryStatus: 'pending' },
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

describe('session end and summary', () => {
  const ended: ServerMessage = {
    type: 'session.ended',
    sessionId: 's1',
    endedAt: '2026-11-20T15:00:00.000Z',
    durationMs: 3_600_000,
    segmentCount: 42,
    reason: 'user',
    downloads,
    summaryStatus: 'pending',
  };

  it('session.ended clears partials and records the facts', () => {
    const s = live([partial(1, 'x'), ended]);
    expect(s.phase).toBe('ended');
    expect(s.partial).toBeNull();
    expect(s.ended).toMatchObject({ durationMs: 3_600_000, segmentCount: 42, reason: 'user' });
    expect(s.summaryStatus).toBe('pending');
  });

  it('summary.ready / summary.failed', () => {
    let s = live([ended, { type: 'summary.failed', sessionId: 's1', error: err('SUMMARY_TIMEOUT') }]);
    expect(s.summaryStatus).toBe('failed');
    expect(s.summaryError?.code).toBe('SUMMARY_TIMEOUT');
    s = run([{ type: 'local/summary-requested' }], s);
    expect(s.summaryStatus).toBe('pending');
    expect(s.summaryError).toBeNull();
    s = sessionReducer(s, { type: 'summary.ready', sessionId: 's1', summary });
    expect(s.summaryStatus).toBe('ready');
    expect(s.summary?.title).toBe('Launch planning');
  });

  it('polling results update the summary state', () => {
    let s = live([ended]);
    s = sessionReducer(s, { type: 'local/summary-polled', response: { status: 'pending' } });
    expect(s.summaryStatus).toBe('pending');
    s = sessionReducer(s, { type: 'local/summary-polled', response: { status: 'ready', summary } });
    expect(s.summary).toEqual(summary);
    s = sessionReducer(s, { type: 'local/summary-polled', response: { status: 'failed', error: err('TRANSCRIPT_EMPTY', false) } });
    expect(s.summaryError?.code).toBe('TRANSCRIPT_EMPTY');
  });

  it('local/session-info (REST fallback) can finish the session', () => {
    const s = live([
      { type: 'local/session-info', info: {
        sessionId: 's1', state: 'ended', config: sessionConfig, startedAt: 'a', endedAt: 'b',
        durationMs: 5, segmentCount: 2, summaryStatus: 'ready', downloads,
      } },
    ]);
    expect(s.phase).toBe('ended');
    expect(s.summaryStatus).toBe('ready');
    expect(s.ended?.segmentCount).toBe(2);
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
