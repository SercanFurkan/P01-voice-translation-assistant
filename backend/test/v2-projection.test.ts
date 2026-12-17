import { describe, expect, it } from 'vitest';
import {
  V2_SERVER_MESSAGE_TYPES,
  type MeetingNotes,
  type ServerMessage,
  type ServerMessageV3,
  type ServiceModes,
  type SpeakersUpdateMessage,
  type ExportJobUpdateMessage,
  type TranscriptSegment,
} from '@p01/shared';
import { toV2 } from '../src/ws/v2-projection';

const FORBIDDEN_KEYS = ['speakerId', 'speakerIds', 'ownerSpeakerId', 'diarization', 'speakers', 'futureField'];

/** Every key path (recursive) of a JSON value that is one of the forbidden v3 / future keys. */
function leakedKeys(value: unknown, path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((v, i) => leakedKeys(v, `${path}[${i}]`));
  if (typeof value !== 'object' || value === null) return [];
  return Object.entries(value).flatMap(([k, v]) => [
    ...(FORBIDDEN_KEYS.includes(k) ? [`${path}.${k}`] : []),
    ...leakedKeys(v, `${path}.${k}`),
  ]);
}

const modes: ServiceModes = {
  stt: { provider: 'soniox', mode: 'real' },
  translator: { model: 'haiku', mode: 'real' },
  notes: { model: 'sonnet', mode: 'real' },
  liveNotes: { model: 'haiku', mode: 'real', enabled: true },
};
const downloads = { markdown: '/m', text: '/t', notes: '/n' };
const err = { code: 'TRANSLATION_FAILED', message: 'boom', retryable: true, retryAfterMs: 5 } as const;

/** A copy of an object with a future key (and optional v3 keys) added. */
const extra = <T extends object>(o: T, more: Record<string, unknown> = {}): T => ({ ...o, futureField: 1, ...more });

const segment = (over: Partial<TranscriptSegment> = {}): TranscriptSegment => ({
  id: 'seg-000001',
  index: 0,
  text: 'Merhaba',
  language: 'tr',
  startMs: 0,
  endMs: 1000,
  source: 'mic',
  translation: { status: 'done', language: 'en', text: 'Hello' },
  finalizedAt: '2026-12-02T10:00:00.000Z',
  ...over,
});

const notes = (): MeetingNotes => ({
  sessionId: 's',
  kind: 'final',
  language: 'tr',
  origin: 'generated',
  translatedFrom: null,
  title: 'T',
  overview: 'O',
  keyPoints: [{ text: 'k', sourceSegmentIds: ['seg-000001'] }],
  decisions: [{ text: 'd', sourceSegmentIds: [] }],
  actionItems: [{ owner: 'Ayse', task: 'send', due: 'Friday', sourceSegmentIds: ['seg-000001'] }],
  openQuestions: [{ text: 'q', sourceSegmentIds: [] }],
  keywords: ['budget'],
  coveredSegmentCount: 1,
  generatedAt: '2026-12-02T10:00:00.000Z',
  model: 'sonnet',
});

/** Plain v2 messages, one per v2 type (plus variants). */
const v2Messages: ServerMessage[] = [
  {
    type: 'session.started',
    sessionId: 's',
    resumeToken: 'tok',
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, notesLanguages: ['tr'], audioSources: ['mic'], translatePartials: false, liveNotes: true },
    startedAt: '2026-12-02T10:00:00.000Z',
    services: modes,
    downloads,
  },
  {
    type: 'session.snapshot',
    sessionId: 's',
    state: 'active',
    config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: false, notesLanguages: ['tr', 'en'], audioSources: ['mic', 'tab'], translatePartials: true, liveNotes: false },
    startedAt: '2026-12-02T10:00:00.000Z',
    segments: [
      segment(),
      segment({ id: 'seg-000002', index: 1, translation: { status: 'failed', language: 'en', text: null, error: err } }),
      segment({ id: 'seg-000003', index: 2, translation: null }),
    ],
    partial: { segmentId: 'seg-000004', revision: 2, text: 'x', language: null, startMs: 5 },
    notes: {
      variants: [
        { language: 'tr', origin: 'generated', status: 'ready', error: null },
        { language: 'en', origin: 'translated', status: 'failed', error: err },
      ],
    },
    liveNotes: { ...notes(), kind: 'live' },
    finalNotes: [notes()],
    services: modes,
    downloads,
  },
  { type: 'transcript.partial', segmentId: 'seg-000001', revision: 1, text: 'Mer', language: 'tr', startMs: 0 },
  { type: 'transcript.final', segment: segment() },
  { type: 'translation.draft', segmentId: 'seg-000001', revision: 3, language: 'en', text: 'Hel' },
  { type: 'translation.partial', segmentId: 'seg-000001', language: 'en', text: 'Hello' },
  { type: 'translation.final', segmentId: 'seg-000001', language: 'en', text: 'Hello', translationMs: 300, pipelineMs: 900 },
  { type: 'translation.failed', segmentId: 'seg-000001', error: err },
  { type: 'status', sessionId: 's', state: 'active', stt: 'connected', translation: 'ok', liveNotes: 'ok', services: modes },
  { type: 'error', error: { code: 'INVALID_STATE', message: 'm', retryable: false }, fatal: false },
  { type: 'error', error: err, fatal: true, segmentId: 'seg-000001' },
  {
    type: 'session.ended',
    sessionId: 's',
    endedAt: '2026-12-02T11:00:00.000Z',
    durationMs: 3_600_000,
    segmentCount: 3,
    reason: 'user',
    downloads,
    notes: { variants: [{ language: 'tr', origin: 'generated', status: 'pending', error: null }] },
  },
  { type: 'notes.live', sessionId: 's', notes: { ...notes(), kind: 'live' } },
  { type: 'notes.ready', sessionId: 's', notes: notes() },
  { type: 'notes.status', sessionId: 's', notes: { variants: [{ language: 'tr', origin: 'generated', status: 'ready', error: null }] } },
  { type: 'pong', t: 1, serverTime: 2 },
];

const SPK = { speakerId: 'spk-1', speakerIds: ['spk-1'], ownerSpeakerId: 'spk-1', diarization: true, speakers: [{ id: 'spk-1' }] };

/** The same messages, but every nested shape carries v3 / future keys, as a real v3 session would produce. */
function maximalV3(m: ServerMessage): ServerMessageV3 {
  const seg = (s: TranscriptSegment): TranscriptSegment =>
    extra(
      {
        ...s,
        translation: s.translation
          ? extra({ ...s.translation, ...(s.translation.error ? { error: extra(s.translation.error) } : {}) })
          : null,
      },
      SPK,
    );
  const n = (x: MeetingNotes): MeetingNotes =>
    extra(
      {
        ...x,
        keyPoints: x.keyPoints.map((i) => extra(i, SPK)),
        decisions: x.decisions.map((i) => extra(i, SPK)),
        openQuestions: x.openQuestions.map((i) => extra(i, SPK)),
        actionItems: x.actionItems.map((i) => extra(i, SPK)),
      },
      SPK,
    );
  const info = <T extends { variants: Array<{ error: object | null }> }>(i: T): T =>
    extra({ ...i, variants: i.variants.map((v) => extra({ ...v, error: v.error ? extra(v.error) : null })) });
  const cfg = <T extends object>(c: T): T => extra(c, { diarization: true });
  const svc = (s: ServiceModes): ServiceModes =>
    extra({ ...s, stt: extra(s.stt), translator: extra(s.translator), notes: extra(s.notes), liveNotes: extra(s.liveNotes) });
  switch (m.type) {
    case 'session.started':
      return extra({ ...m, config: cfg(m.config), services: svc(m.services), downloads: extra(m.downloads) }, SPK);
    case 'session.snapshot':
      return extra(
        {
          ...m,
          config: cfg(m.config),
          segments: m.segments.map(seg),
          partial: m.partial ? extra(m.partial, SPK) : null,
          notes: info(m.notes),
          liveNotes: m.liveNotes ? n(m.liveNotes) : null,
          finalNotes: m.finalNotes.map(n),
          services: svc(m.services),
          downloads: extra(m.downloads),
        },
        SPK,
      );
    case 'transcript.partial':
    case 'translation.draft':
    case 'translation.partial':
    case 'translation.final':
    case 'pong':
      return extra(m, SPK);
    case 'transcript.final':
      return extra({ ...m, segment: seg(m.segment) }, SPK);
    case 'translation.failed':
    case 'error':
      return extra({ ...m, error: extra(m.error) }, SPK);
    case 'status':
      return extra({ ...m, services: svc(m.services) }, SPK);
    case 'session.ended':
      return extra({ ...m, downloads: extra(m.downloads), notes: info(m.notes) }, SPK);
    case 'notes.live':
    case 'notes.ready':
      return extra({ ...m, notes: n(m.notes) }, SPK);
    case 'notes.status':
      return extra({ ...m, notes: info(m.notes) }, SPK);
  }
}

const cases = v2Messages.map((m, i) => [`${m.type} #${i}`, m] as const);

describe('toV2', () => {
  it('the fixture list covers every v2 message type', () => {
    expect([...new Set(v2Messages.map((m) => m.type))].sort()).toEqual([...V2_SERVER_MESSAGE_TYPES].sort());
  });

  it.each(cases)('a plain v2 message passes deep-equal (%s)', (_name, message) => {
    expect(toV2(message)).toStrictEqual(message);
    expect(JSON.parse(JSON.stringify(toV2(message)))).toStrictEqual(JSON.parse(JSON.stringify(message)));
  });

  it.each(cases)('a maximal v3 message projects to the v2 shape with no v3 key (%s)', (_name, message) => {
    const maximal = maximalV3(message);
    // The fixture really contains the v3 keys (otherwise this test proves nothing).
    expect(leakedKeys(maximal).length).toBeGreaterThan(0);
    const projected = toV2(maximal);
    expect(leakedKeys(JSON.parse(JSON.stringify(projected)))).toEqual([]);
    expect(projected).toStrictEqual(message);
  });

  it('keys of undefined values are not emitted (optional keys appear only when present)', () => {
    const projected = toV2({
      type: 'error',
      error: { code: 'INTERNAL_ERROR', message: 'x', retryable: false, retryAfterMs: undefined },
      fatal: true,
      segmentId: undefined,
    });
    expect(Object.keys(projected as object).sort()).toEqual(['error', 'fatal', 'type']);
    expect(Object.keys((projected as { error: object }).error).sort()).toEqual(['code', 'message', 'retryable']);
  });

  it('keeps keywords on notes and omits them when absent', () => {
    const withKw = toV2({ type: 'notes.ready', sessionId: 's', notes: notes() }) as Extract<ServerMessage, { type: 'notes.ready' }>;
    expect(withKw.notes.keywords).toEqual(['budget']);
    const { keywords: _k, ...noKw } = notes();
    void _k;
    const without = toV2({ type: 'notes.ready', sessionId: 's', notes: noKw }) as Extract<ServerMessage, { type: 'notes.ready' }>;
    expect('keywords' in without.notes).toBe(false);
  });

  it.each(['UNAUTHENTICATED', 'TOKEN_EXPIRED', 'CONSENT_REQUIRED', 'RATE_LIMITED', 'EMAIL_TAKEN', 'INVALID_CREDENTIALS'] as const)(
    'passes the account / extension / consent error %s to v2 sockets unchanged (ARCHITECTURE §14.5, §16)',
    (code) => {
      const message: ServerMessage = { type: 'error', error: { code, message: 'Log in to continue.', retryable: false }, fatal: true };
      expect(toV2(message)).toStrictEqual(message);
    },
  );

  it('strips NotesInfo.speakerPass (v3 only, §17.13) from session.ended, notes.status and the snapshot', () => {
    const variants = [{ language: 'tr' as const, origin: 'generated' as const, status: 'pending' as const, error: null }];
    const status = toV2({ type: 'notes.status', sessionId: 's', notes: { variants, speakerPass: 'running' } });
    expect(status).toEqual({ type: 'notes.status', sessionId: 's', notes: { variants } });
    for (const m of v2Messages.filter((f) => f.type === 'session.ended' || f.type === 'session.snapshot')) {
      const withPass = structuredClone(m) as typeof m & { notes: { speakerPass?: 'running' } };
      withPass.notes.speakerPass = 'running';
      expect(JSON.stringify(toV2(withPass))).not.toContain('speakerPass');
    }
  });

  it('drops speakers.update', () => {
    const update: SpeakersUpdateMessage = {
      type: 'speakers.update',
      sessionId: 's',
      speakers: [{ id: 'spk-1', ordinal: 1, label: 'Speaker 1', displayName: null, origin: 'diarization', mergedInto: null }],
    };
    expect(toV2(update)).toBeNull();
  });

  it('drops export.job (v3 only)', () => {
    const job: ExportJobUpdateMessage = {
      type: 'export.job',
      job: { jobId: 'j', sessionId: 's', destination: 'notion', status: 'pending', createdAt: 'x', updatedAt: 'x' },
    };
    expect(toV2(job)).toBeNull();
  });

  it('drops a message type that no v2 client knows (future v3-only messages)', () => {
    expect(toV2({ type: 'something.new', sessionId: 's' } as unknown as ServerMessageV3)).toBeNull();
  });

  it('does not mutate its input and does not share arrays with it', () => {
    const input = maximalV3(v2Messages[1]!) as Extract<ServerMessage, { type: 'session.snapshot' }>;
    const before = JSON.stringify(input);
    const out = toV2(input) as Extract<ServerMessage, { type: 'session.snapshot' }>;
    expect(JSON.stringify(input)).toBe(before);
    expect(out.segments).not.toBe(input.segments);
  });
});
