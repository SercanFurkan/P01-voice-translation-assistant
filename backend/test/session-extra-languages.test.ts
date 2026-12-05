import { describe, expect, it } from 'vitest';
import type { ServerMessageV3, SegmentTranslation } from '@p01/shared';
import { toV2 } from '../src/ws/v2-projection';
import { CapturingSink, err, openHarness, tick, type Harness, type TranslatorCall } from './helpers/fakes';

const withExtras = (over: Parameters<typeof openHarness>[0] = {}) =>
  openHarness({ config: { extraTargetLanguages: ['de', 'fr'] }, ...over });

/** Succeed every translator call that has started and not been settled yet, until no more start. */
async function settleAll(h: Harness, text?: (c: TranslatorCall) => string): Promise<void> {
  const done = new Set<TranslatorCall>();
  for (let round = 0; round < 20; round++) {
    await tick();
    const next = h.translator.calls.filter((c) => !done.has(c));
    if (next.length === 0) return;
    for (const c of next) {
      done.add(c);
      c.succeed(text?.(c));
    }
  }
}

const finals = (h: Harness) => h.sink.ofType('translation.final').map((m) => [m.segmentId, m.language, m.text]);

describe('extra target languages in the session pipeline', () => {
  it('every final gets one translation per language, from the original text', async () => {
    const h = await withExtras();
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 1000);
    await settleAll(h);
    expect(h.translator.calls.map((c) => [c.request.sourceLanguage, c.request.targetLanguage, c.request.text])).toEqual([
      ['tr', 'en', 'Merhaba dünya.'],
      ['tr', 'de', 'Merhaba dünya.'],
      ['tr', 'fr', 'Merhaba dünya.'],
    ]);
    expect(finals(h)).toEqual([
      ['seg-000001', 'en', '[en] Merhaba dünya.'],
      ['seg-000001', 'de', '[de] Merhaba dünya.'],
      ['seg-000001', 'fr', '[fr] Merhaba dünya.'],
    ]);
    const seg = h.session.segments[0]!;
    expect(seg.translation).toEqual({ status: 'done', language: 'en', text: '[en] Merhaba dünya.' });
    expect(seg.extraTranslations).toEqual([
      { status: 'done', language: 'de', text: '[de] Merhaba dünya.' },
      { status: 'done', language: 'fr', text: '[fr] Merhaba dünya.' },
    ]);
  });

  it('the final segment announces the extras as pending, in config order', async () => {
    const h = await withExtras();
    h.stt.current.final('Merhaba.', 'tr');
    const seg = h.sink.ofType('transcript.final')[0]!.segment;
    expect(seg.extraTranslations).toEqual([
      { status: 'pending', language: 'de', text: null },
      { status: 'pending', language: 'fr', text: null },
    ]);
    h.session.dispose();
  });

  it('direction rule: a segment in an extra language is not translated into it; unknown language gets all', async () => {
    const h = await withExtras({ env: { TRANSLATION_CONCURRENCY: '16' } });
    h.stt.current.final('Hallo zusammen.', 'de');
    h.stt.current.final('???', null);
    h.stt.current.final('Hello.', 'en'); // bidirectional: primary goes to tr; extras: both
    await tick();
    const segs = h.sink.ofType('transcript.final').map((m) => m.segment);
    expect(segs[0]!.extraTranslations!.map((t) => t.language)).toEqual(['fr']);
    expect(segs[1]!.extraTranslations!.map((t) => t.language)).toEqual(['de', 'fr']);
    expect(segs[2]!.extraTranslations!.map((t) => t.language)).toEqual(['de', 'fr']);
    expect(h.translator.calls.map((c) => [c.request.segmentId, c.request.targetLanguage])).toEqual([
      ['seg-000001', 'en'],
      ['seg-000001', 'fr'], // the segment is German: no German extra
      ['seg-000002', 'en'],
      ['seg-000002', 'de'], // unknown language: every extra
      ['seg-000002', 'fr'],
      ['seg-000003', 'tr'], // bidirectional primary for English
      ['seg-000003', 'de'],
      ['seg-000003', 'fr'],
    ]);
    h.session.dispose();
  });

  it('one-way mode: a skipped primary does not skip the extras', async () => {
    const h = await withExtras({ config: { bidirectional: false, extraTargetLanguages: ['de'] } });
    h.stt.current.final('Hello there.', 'en');
    await settleAll(h);
    const seg = h.session.segments[0]!;
    expect(seg.translation).toEqual({ status: 'skipped', language: 'en', text: null });
    expect(seg.extraTranslations).toEqual([{ status: 'done', language: 'de', text: '[de] Hello there.' }]);
    expect(h.translator.calls.map((c) => c.request.targetLanguage)).toEqual(['de']);
  });

  it('without extras nothing changes: no field on the segment, one call per final', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba.', 'tr');
    await settleAll(h);
    expect('extraTranslations' in h.session.segments[0]!).toBe(false);
    expect(h.translator.calls).toHaveLength(1);
  });

  it('a primary job is never queued behind extras: waiting primaries start before waiting extras', async () => {
    const h = await withExtras({ env: { TRANSLATION_CONCURRENCY: '3' } });
    for (let i = 1; i <= 4; i++) h.stt.current.final(`Cümle ${i}.`, 'tr', i * 1000, i * 1000 + 500);
    await tick();
    const started = () => h.translator.calls.map((c) => [c.request.segmentId, c.request.targetLanguage]);
    // 3 slots: p1 runs, one extra of final 1 uses the spare capacity, the second extra has to wait, p2 takes the last slot
    expect(started()).toEqual([['seg-000001', 'en'], ['seg-000001', 'de'], ['seg-000002', 'en']]);
    h.translator.calls[0]!.succeed(); // frees a slot: the waiting primaries p3 go before the waiting extra (fr of final 1)
    await tick();
    expect(started()[3]).toEqual(['seg-000003', 'en']);
    h.translator.calls[1]!.succeed();
    await tick();
    expect(started()[4]).toEqual(['seg-000004', 'en']);
    await settleAll(h);
    const targets = started();
    expect(targets).toHaveLength(12);
    // every primary was started before the first extra that had to wait
    expect(targets.findIndex(([, l]) => l === 'fr')).toBeGreaterThan(targets.findIndex(([id, l]) => id === 'seg-000004' && l === 'en'));
  });

  it('while extras run, a late primary still finds a free slot', async () => {
    const h = await withExtras({ env: { TRANSLATION_CONCURRENCY: '3' } });
    h.stt.current.final('Bir.', 'tr', 0, 500);
    await tick();
    h.translator.calls[0]!.succeed(); // primary done, extras start
    await tick();
    h.stt.current.final('İki.', 'tr', 600, 1100);
    await tick();
    expect(h.translator.calls.some((c) => c.request.segmentId === 'seg-000002' && c.request.targetLanguage === 'en')).toBe(true);
    h.session.dispose();
  });

  it('one language failing does not affect the others, the primary health or the counters', async () => {
    const h = await withExtras({ env: { TRANSLATION_CONCURRENCY: '16' } });
    h.stt.current.final('Merhaba.', 'tr', 0, 500);
    await tick();
    const [p, de, fr] = h.translator.calls;
    de!.fail(err('TRANSLATION_FAILED', true));
    p!.succeed('Hello.');
    fr!.succeed('Bonjour.');
    await tick();
    const failed = h.sink.ofType('translation.failed');
    expect(failed).toEqual([{ type: 'translation.failed', segmentId: 'seg-000001', language: 'de', error: expect.objectContaining({ code: 'TRANSLATION_FAILED', retryable: true }) }]);
    expect(finals(h).sort()).toEqual([['seg-000001', 'en', 'Hello.'], ['seg-000001', 'fr', 'Bonjour.']]);
    const seg = h.session.segments[0]!;
    expect(seg.translation!.status).toBe('done');
    expect(seg.extraTranslations!.map((t) => [t.language, t.status])).toEqual([['de', 'failed'], ['fr', 'done']]);
    expect(h.session.translationHealth).toBe('ok');
    expect(h.sink.ofType('status')).toEqual([]);
  });

  it('failures of extras alone never degrade status.translation', async () => {
    const h = await withExtras({ env: { TRANSLATION_CONCURRENCY: '16' } });
    for (let i = 0; i < 5; i++) h.stt.current.final(`Cümle ${i}.`, 'tr', i * 100, i * 100 + 50);
    await tick();
    for (const c of h.translator.calls) {
      if (c.request.targetLanguage === 'en') c.succeed();
      else c.fail(err('TRANSLATION_FAILED', true));
    }
    await tick();
    expect(h.sink.ofType('translation.failed')).toHaveLength(10);
    expect(h.session.translationHealth).toBe('ok');
  });

  it('streams partials per language; pipelineMs samples and health use the primary only', async () => {
    const h = await withExtras({ config: { extraTargetLanguages: ['de'] } });
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 100);
    await tick();
    const [p, de] = h.translator.calls;
    de!.options.onPartial?.('Hallo');
    await tick();
    expect(h.sink.ofType('translation.partial')).toEqual([{ type: 'translation.partial', segmentId: 'seg-000001', language: 'de', text: 'Hallo' }]);
    expect(h.session.segments[0]!.extraTranslations![0]).toEqual({ status: 'streaming', language: 'de', text: 'Hallo' });
    p!.succeed();
    de!.succeed('Hallo Welt.');
    await tick();
    expect(h.session.pipelineLatencies).toHaveLength(1); // primary only
    expect(h.sink.ofType('translation.final')).toHaveLength(2);
  });

  it('translation.retry with a language retries only that extra; a primary retry is unchanged', async () => {
    const h = await withExtras({ config: { extraTargetLanguages: ['de'] } });
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed();
    h.translator.calls[1]!.fail(err('TRANSLATION_FAILED', true));
    await tick();
    expect(h.session.retryTranslation('seg-000001')).toMatchObject({ ok: false }); // primary is done
    expect(h.session.retryTranslation('seg-000001', 'fr')).toMatchObject({ ok: false }); // not an extra of the session
    expect(h.session.retryTranslation('seg-000001', 'de')).toEqual({ ok: true });
    await tick();
    expect(h.translator.calls).toHaveLength(3);
    expect(h.translator.calls[2]!.request.targetLanguage).toBe('de');
    h.translator.calls[2]!.succeed('Hallo.');
    await tick();
    expect(h.session.segments[0]!.extraTranslations).toEqual([{ status: 'done', language: 'de', text: 'Hallo.' }]);
  });

  it('a non-retryable extra failure cannot be retried', async () => {
    const h = await withExtras({ config: { extraTargetLanguages: ['de'] } });
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[1]!.fail(err('TRANSLATION_REFUSED', false));
    await tick();
    expect(h.session.retryTranslation('seg-000001', 'de')).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
    h.session.dispose();
  });

  it('ending: leftovers are failed with TRANSLATION_TIMEOUT per language; stored state is complete', async () => {
    const h = await withExtras({ config: { extraTargetLanguages: ['de'] }, timeouts: { translationDrainMs: 20 } });
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[0]!.succeed();
    await h.session.end('user');
    const seg = h.session.segments[0]!;
    expect(seg.extraTranslations![0]).toMatchObject({ status: 'failed', language: 'de', error: { code: 'TRANSLATION_TIMEOUT' } });
    expect(h.sink.ofType('translation.failed')).toEqual([expect.objectContaining({ language: 'de' })]);
  });
});

/* -------------------------------------------------------------------------------------------------------------- */
/* v2 compatibility: the stream of a v2 connection is exactly today's stream                                       */
/* -------------------------------------------------------------------------------------------------------------- */

/** Masks the values that differ between two runs (ids, clocks, timings). */
function normalise(m: ServerMessageV3): unknown {
  return JSON.parse(
    JSON.stringify(m, (key, value: unknown) => {
      if (['sessionId', 'resumeToken', 'startedAt', 'finalizedAt', 'translationMs', 'pipelineMs', 'endedAt', 'durationMs', 'serverTime'].includes(key)) return '<masked>';
      if (key === 'downloads') return '<downloads>';
      return value;
    }),
  );
}

async function script(h: Harness): Promise<void> {
  h.stt.current.partial('Merhaba', 'tr', 0);
  h.stt.current.final('Merhaba dünya.', 'tr', 0, 800);
  h.stt.current.final('Hello there.', 'en', 900, 1500);
  h.stt.current.final('Garip bir cümle.', null, 1600, 2200);
  await tick();
  for (const c of h.translator.calls) {
    if (c.request.segmentId === 'seg-000003' && c.request.targetLanguage === 'en') c.fail(err('TRANSLATION_FAILED', true));
    else c.succeed(`[${c.request.targetLanguage}] ${c.request.text}`);
  }
  await tick();
}

describe('protocol v2 sees exactly today\'s stream', () => {
  it('live stream: v2 projection of a session with 2 extras == stream of the same session without extras', async () => {
    const plain = await openHarness({ env: { TRANSLATION_CONCURRENCY: '16' } });
    const extras = await withExtras({ env: { TRANSLATION_CONCURRENCY: '16' } });
    await script(plain);
    await script(extras);

    const v2 = extras.sink.messages.map((m) => toV2(m, { extraLanguages: extras.session.config.extraTargetLanguages })).filter((m) => m !== null);
    const baseline = plain.sink.messages.map((m) => toV2(m)).filter((m) => m !== null);
    expect(v2.map(normalise)).toEqual(baseline.map(normalise));
    // and the v3 stream really contains the extras
    expect(extras.sink.messages.some((m) => m.type === 'translation.final' && m.language === 'de')).toBe(true);
    expect(extras.sink.messages.some((m) => m.type === 'translation.failed' && m.language === 'de')).toBe(false);
  });

  it('translation.failed of an extra is dropped for v2; the primary failure passes unchanged', async () => {
    const extra = { type: 'translation.failed', segmentId: 'seg-000001', language: 'de', error: { code: 'TRANSLATION_FAILED', message: 'x', retryable: true } } as const;
    const primary = { type: 'translation.failed', segmentId: 'seg-000001', error: { code: 'TRANSLATION_FAILED', message: 'x', retryable: true } } as const;
    expect(toV2(extra)).toBeNull();
    expect(toV2(primary)).toEqual(primary);
  });

  it('snapshot after a resume: v2 projection == the snapshot of a session without extras (config and segments whitelisted)', async () => {
    const plain = await openHarness({ env: { TRANSLATION_CONCURRENCY: '16' } });
    const extras = await withExtras({ env: { TRANSLATION_CONCURRENCY: '16' } });
    await script(plain);
    await script(extras);
    const snapshotOf = (h: Harness): ServerMessageV3 => {
      const sink = new CapturingSink();
      h.session.attach(sink);
      return sink.ofType('session.snapshot')[0]!;
    };
    const v3 = snapshotOf(extras);
    const v2 = toV2(v3, { extraLanguages: ['de', 'fr'] });
    expect(JSON.stringify(v2)).not.toMatch(/extraTranslations|extraTargetLanguages/);
    expect(normalise(v2 as ServerMessageV3)).toEqual(normalise(toV2(snapshotOf(plain))!));
    // the v3 snapshot keeps them
    const snap = v3 as Extract<ServerMessageV3, { type: 'session.snapshot' }>;
    expect(snap.config.extraTargetLanguages).toEqual(['de', 'fr']);
    expect(snap.segments[0]!.extraTranslations).toHaveLength(2);
  });

  it('session.started and transcript.final of a v2 connection carry no v3 key', async () => {
    const extras = await withExtras();
    extras.stt.current.final('Merhaba.', 'tr');
    const fin = toV2(extras.sink.ofType('transcript.final')[0]!, { extraLanguages: ['de', 'fr'] });
    expect(JSON.stringify(fin)).not.toContain('extraTranslations');
    expect(extras.session.config.extraTargetLanguages).toEqual(['de', 'fr']);
    extras.session.dispose();
  });
});

describe('store round trip of extra translations', () => {
  it('appendExtraTranslation is persisted and reloaded in config order (files)', async () => {
    const h = await withExtras({ config: { extraTargetLanguages: ['de', 'fr'] } });
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    // fr finishes before de
    h.translator.calls[0]!.succeed();
    await tick();
    h.translator.calls[2]?.succeed('Bonjour.');
    h.translator.calls[1]!.succeed('Hallo.');
    await settleAll(h);
    await h.session.end('user');
    const view = await h.store.load(h.session.id);
    const loaded = view!.segments[0]!.extraTranslations as SegmentTranslation[];
    expect(loaded.map((t) => [t.language, t.status, t.text])).toEqual([['de', 'done', 'Hallo.'], ['fr', 'done', 'Bonjour.']]);
  });
});
