import { describe, expect, it } from 'vitest';
import type { MeetingNotes, ServerMessage, TranscriptSegment } from '@p01/shared';
import type { PanelEvent, PanelPortMessage } from '../src/messages';
import { PanelHub, type PortLike } from '../src/offscreen/hub';
import { buildSpeakerViews, resolveSpeaker } from '../src/panel/speakers';
import { TranscriptRow } from '../src/panel/TranscriptRow';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { initialPanelState, notesPending, reducePanel, type PanelState } from '../src/panel/reducer';

const S = (msg: unknown): PanelEvent => ({ kind: 'server', msg: msg as ServerMessage });
const fold = (events: PanelEvent[], from: PanelState = initialPanelState) => events.reduce(reducePanel, from);

const seg = (id: string, index: number, text: string): TranscriptSegment => ({
  id, index, text, language: 'tr', startMs: 0, endMs: 1000, source: 'tab',
  translation: { status: 'pending', language: 'en', text: null }, finalizedAt: '2026-12-02T10:00:00Z',
});
const notes = (kind: 'live' | 'final', language: 'tr' | 'en', title: string): MeetingNotes => ({
  sessionId: 's1', kind, language, origin: 'generated', translatedFrom: null, title, overview: 'o',
  keyPoints: [], decisions: [], actionItems: [], openQuestions: [], coveredSegmentCount: 1, generatedAt: '', model: 'mock',
});
const STARTED = S({ type: 'session.started', sessionId: 's1', resumeToken: 'r', config: { sourceLanguage: 'tr', targetLanguage: 'en' }, startedAt: '', services: {}, downloads: { markdown: '/m', text: '/t', notes: '/n' } });

describe('panel reducer', () => {
  it('partials: newer revisions replace, stale ones are dropped, empty text removes', () => {
    let s = fold([STARTED, S({ type: 'transcript.partial', segmentId: 'a', revision: 2, text: 'Merhaba dü', language: 'tr', startMs: 0 })]);
    s = reducePanel(s, S({ type: 'transcript.partial', segmentId: 'a', revision: 1, text: 'Mer', language: 'tr', startMs: 0 }));
    expect(s.rows).toEqual([expect.objectContaining({ id: 'a', text: 'Merhaba dü', final: false })]);
    s = reducePanel(s, S({ type: 'transcript.partial', segmentId: 'a', revision: 3, text: '', language: 'tr', startMs: 0 }));
    expect(s.rows).toEqual([]);
  });

  it('final replaces the partial; translation streams then completes; failures are marked', () => {
    const s = fold([
      STARTED,
      S({ type: 'transcript.partial', segmentId: 'a', revision: 1, text: 'Merh', language: 'tr', startMs: 0 }),
      S({ type: 'transcript.final', segment: seg('a', 0, 'Merhaba dünya.') }),
      S({ type: 'transcript.partial', segmentId: 'a', revision: 9, text: 'late', language: 'tr', startMs: 0 }),
      S({ type: 'translation.partial', segmentId: 'a', language: 'en', text: 'Hello' }),
      S({ type: 'translation.final', segmentId: 'a', language: 'en', text: 'Hello world.', translationMs: 300, pipelineMs: 1800 }),
      S({ type: 'transcript.final', segment: seg('b', 1, 'İkinci.') }),
      S({ type: 'translation.failed', segmentId: 'b', error: { code: 'TRANSLATION_FAILED', message: 'x', retryable: true } }),
    ]);
    expect(s.rows.map((r) => [r.id, r.text, r.final, r.translation?.text ?? null, r.translation?.status])).toEqual([
      ['a', 'Merhaba dünya.', true, 'Hello world.', 'done'],
      ['b', 'İkinci.', true, null, 'failed'],
    ]);
    expect(s.lastPipelineMs).toBe(1800);
  });

  it('live notes, end, notes pending → ready', () => {
    let s = fold([STARTED, S({ type: 'notes.live', sessionId: 's1', notes: notes('live', 'tr', 'Taslak') })]);
    expect(s.liveNotes?.title).toBe('Taslak');
    s = fold([
      S({ type: 'session.ended', sessionId: 's1', endedAt: '', durationMs: 1, segmentCount: 1, reason: 'user', downloads: { markdown: '/m', text: '/t', notes: '/n' }, notes: { variants: [{ language: 'tr', origin: 'generated', status: 'pending', error: null }] } }),
    ], s);
    expect(s.sessionState).toBe('ended');
    expect(notesPending(s)).toBe(true);
    s = fold([
      S({ type: 'notes.ready', sessionId: 's1', notes: notes('final', 'tr', 'Son') }),
      S({ type: 'notes.status', sessionId: 's1', notes: { variants: [{ language: 'tr', origin: 'generated', status: 'ready', error: null }] } }),
    ], s);
    expect(notesPending(s)).toBe(false);
    expect(s.finalNotes.map((n) => n.title)).toEqual(['Son']);
  });

  it('snapshot replaces the state (resume)', () => {
    const s = fold([
      STARTED,
      S({ type: 'transcript.final', segment: seg('old', 0, 'eski') }),
      S({ type: 'session.snapshot', sessionId: 's1', state: 'active', config: {}, startedAt: '', segments: [seg('x', 0, 'bir'), seg('y', 1, 'iki')], partial: { segmentId: 'z', revision: 1, text: 'üç', language: 'tr', startMs: 0 }, notes: { variants: [] }, liveNotes: null, finalNotes: [], services: {}, downloads: {} }),
    ]);
    expect(s.rows.map((r) => r.id)).toEqual(['x', 'y', 'z']);
  });

  it('local events: phase, warnings (deduplicated) and failures', () => {
    const s = fold([
      { kind: 'phase', phase: 'live' },
      { kind: 'warning', code: 'MIC_DENIED', text: 'mic' },
      { kind: 'warning', code: 'MIC_DENIED', text: 'mic' },
      { kind: 'failure', code: 'TAB_CAPTURE_FAILED', text: 'no tab' },
    ]);
    expect(s.phase).toBe('live');
    expect(s.warnings).toEqual(['mic']);
    expect(s.error).toEqual({ code: 'TAB_CAPTURE_FAILED', message: 'no tab' });
  });
});

class FakePort implements PortLike {
  readonly received: PanelPortMessage[] = [];
  private cbs: Array<() => void> = [];
  postMessage(m: PanelPortMessage): void {
    this.received.push(m);
  }
  onDisconnect = { addListener: (cb: () => void) => void this.cbs.push(cb) };
  disconnect(): void {
    for (const cb of this.cbs) cb();
  }
  /** What a panel shows after folding everything it received. */
  state(): PanelState {
    return this.received.reduce<PanelState>(
      (s, m) => (m.type === 'replay' ? m.events.reduce(reducePanel, initialPanelState) : reducePanel(s, m.event)),
      initialPanelState,
    );
  }
}

describe('PanelHub (fake ports)', () => {
  it('closing and reopening the panel keeps the transcript', () => {
    const hub = new PanelHub();
    const first = new FakePort();
    hub.attach(first);
    hub.publish({ kind: 'phase', phase: 'live' });
    hub.publish(STARTED);
    hub.publish(S({ type: 'transcript.final', segment: seg('a', 0, 'Bir.') }));
    hub.publish(S({ type: 'translation.final', segmentId: 'a', language: 'en', text: 'One.', translationMs: 1, pipelineMs: 1 }));
    expect(first.state().rows).toHaveLength(1);
    first.disconnect();
    expect(hub.portCount).toBe(0);

    hub.publish(S({ type: 'transcript.final', segment: seg('b', 1, 'İki.') })); // while closed
    const reopened = new FakePort();
    hub.attach(reopened);
    const st = reopened.state();
    expect(st.rows.map((r) => [r.text, r.translation?.text ?? null])).toEqual([['Bir.', 'One.'], ['İki.', null]]);
    expect(st.phase).toBe('live');
  });

  it('collapses consecutive partials of one segment and skips pongs in the cache', () => {
    const hub = new PanelHub();
    hub.publish(STARTED);
    for (let r = 1; r <= 50; r++) hub.publish(S({ type: 'transcript.partial', segmentId: 'a', revision: r, text: `t${r}`, language: 'tr', startMs: 0 }));
    hub.publish(S({ type: 'pong', t: 1, serverTime: 2 }));
    const p = new FakePort();
    hub.attach(p);
    const replay = p.received[0];
    expect(replay?.type).toBe('replay');
    if (replay?.type === 'replay') expect(replay.events).toHaveLength(2);
    expect(p.state().rows[0]?.text).toBe('t50');
  });

  it('a new session.started drops the previous meeting from the cache', () => {
    const hub = new PanelHub();
    hub.publish(STARTED);
    hub.publish(S({ type: 'transcript.final', segment: seg('a', 0, 'eski') }));
    hub.publish(STARTED);
    const p = new FakePort();
    hub.attach(p);
    expect(p.state().rows).toEqual([]);
  });
});

const spk = (id: string, ordinal: number, over: Record<string, unknown> = {}) => ({
  id, ordinal, label: `Speaker ${ordinal}`, displayName: null, origin: 'diarization', mergedInto: null, ...over,
});

describe('panel speakers', () => {
  it('speakers.update replaces the list; finals and partials keep speakerId', () => {
    let s = fold([
      STARTED,
      S({ type: 'speakers.update', sessionId: 's1', speakers: [spk('a', 1), spk('b', 2)] }),
      S({ type: 'transcript.partial', segmentId: 'p', revision: 1, text: 'hi', language: 'en', startMs: 0, speakerId: 'b' }),
      S({ type: 'transcript.final', segment: { ...seg('x', 0, 'Hello.'), speakerId: 'a' } }),
    ]);
    expect(s.rows.map((r) => [r.id, r.speakerId])).toEqual([['x', 'a'], ['p', 'b']]);
    s = reducePanel(s, S({ type: 'speakers.update', sessionId: 's1', speakers: [spk('a', 1, { displayName: 'Hasan' })] }));
    expect(s.speakers.map((x) => x.id)).toEqual(['a']);
  });

  it('snapshot carries speakers', () => {
    const s = fold([S({ type: 'session.snapshot', sessionId: 's1', state: 'active', config: {}, segments: [{ ...seg('x', 0, 'Hi'), speakerId: 'a' }], partial: null, notes: null, liveNotes: null, finalNotes: [], downloads: {}, speakers: [spk('a', 1)] })]);
    expect(s.speakers).toHaveLength(1);
    expect(s.rows[0]!.speakerId).toBe('a');
  });

  it('a re-sent final with the same id updates the row instead of duplicating it', () => {
    const s = fold([
      STARTED,
      S({ type: 'transcript.final', segment: seg('x', 0, 'Hello.') }),
      S({ type: 'transcript.final', segment: { ...seg('x', 0, 'Hello.'), speakerId: 'a' } }),
    ]);
    expect(s.rows).toHaveLength(1);
    expect(s.rows[0]!.speakerId).toBe('a');
  });

  it('resolves names: displayName, label fallback, merge chains, unknown ids', () => {
    const list = [spk('a', 1, { displayName: 'Hasan' }), spk('b', 2, { mergedInto: 'a' }), spk('c', 3)] as never[];
    const views = buildSpeakerViews(list);
    expect(resolveSpeaker(views, 'a')).toEqual({ name: 'Hasan', colorIndex: 1 });
    expect(resolveSpeaker(views, 'b')).toEqual({ name: 'Hasan', colorIndex: 1 });
    expect(resolveSpeaker(views, 'c')).toEqual({ name: 'Konuşmacı 3', colorIndex: 3 });
    expect(resolveSpeaker(views, 'zzz')).toBeNull();
    expect(resolveSpeaker(views, undefined)).toBeNull();
  });

  it('renders the name with a colour dot, or nothing without a speaker', () => {
    const row = fold([STARTED, S({ type: 'transcript.final', segment: seg('x', 0, 'Hello.') })]).rows[0]!;
    const html = renderToStaticMarkup(createElement(TranscriptRow, { row, speaker: { name: 'Hasan', colorIndex: 2 } }));
    expect(html).toContain('Hasan');
    expect(html).toContain('spk-dot spk-2');
    expect(renderToStaticMarkup(createElement(TranscriptRow, { row, speaker: null }))).not.toContain('spk');
  });

  it('channel speakers keep the server label', () => {
    const views = buildSpeakerViews([spk('m', 1, { origin: 'channel', label: 'Me' })] as never[]);
    expect(resolveSpeaker(views, 'm')?.name).toBe('Me');
  });

  it('ignores translations into a language other than the session target', () => {
    let s = fold([STARTED, S({ type: 'transcript.final', segment: seg('a', 0, 'Merhaba.') })]);
    s = reducePanel(s, S({ type: 'translation.final', segmentId: 'a', language: 'de', text: 'Hallo.', translationMs: 1, pipelineMs: 2 }));
    expect(s.rows[0]!.translation?.text).toBeNull();
    s = reducePanel(s, S({ type: 'translation.final', segmentId: 'a', language: 'en', text: 'Hello.', translationMs: 1, pipelineMs: 2 }));
    expect(s.rows[0]!.translation?.text).toBe('Hello.');
  });
});

describe('failed state is never silent', () => {
  it('shows a fatal server error message, keeps an existing failure text, and falls back to a generic one', () => {
    const fatal = fold([S({ type: 'error', fatal: true, error: { code: 'ORIGIN_NOT_ALLOWED', message: 'Origin not allowed', retryable: false } }), { kind: 'phase', phase: 'failed' }]);
    expect(fatal.error?.message).toBe('Origin not allowed');
    const withText = fold([{ kind: 'failure', code: 'CONNECT_FAILED', text: 'Sunucu yok' }, { kind: 'phase', phase: 'failed' }]);
    expect(withText.error?.message).toBe('Sunucu yok');
    const bare = fold([{ kind: 'phase', phase: 'failed' }]);
    expect(bare.error?.message).toBeTruthy();
  });
});
