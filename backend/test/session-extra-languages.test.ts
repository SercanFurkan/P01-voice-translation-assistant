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

  it('extras use their own budget: in a burst every primary starts at once (3 slots) while extras run beside them', async () => {
    const h = await withExtras({ env: { TRANSLATION_CONCURRENCY: '3' } });
    for (let i = 1; i <= 4; i++) h.stt.current.final(`Cümle ${i}.`, 'tr', i * 1000, i * 1000 + 500);
    await tick();
    const started = () => h.translator.calls.map((c) => [c.request.segmentId, c.request.targetLanguage]);
    const primaries = () => started().filter(([, l]) => l === 'en').map(([id]) => id);
    // The first three primaries run at once although extras exist; the fourth waits only for a PRIMARY slot.
    expect(primaries()).toEqual(['seg-000001', 'seg-000002', 'seg-000003']);
    // Extras run beside them on their own budget (max(1, 3 - 1) = 2), they do not take primary slots.
    expect(started().filter(([, l]) => l !== 'en').length).toBeLessThanOrEqual(2);
    expect(h.translator.calls.length).toBeLessThanOrEqual(5); // 2 x concurrency - 1 calls in flight
    h.translator.calls[0]!.succeed(); // frees a primary slot: p4 starts (before any extra)
    await tick();
    expect(primaries()).toEqual(['seg-000001', 'seg-000002', 'seg-000003', 'seg-000004']);
    h.translator.calls[1]!.succeed();
    h.translator.calls[2]!.succeed();
    await tick();
    await settleAll(h);
    expect(started()).toHaveLength(12);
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

  it('ending: a slow extra costs only the short grace, a primary that finishes inside its budget is still waited for', async () => {
    const h = await withExtras({ config: { extraTargetLanguages: ['de'] }, timeouts: { translationDrainMs: 3000, extraDrainMs: 60 } });
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    const ending = h.session.end('user');
    await new Promise((r) => setTimeout(r, 150)); // longer than the extra grace: the primary is still open, so the end waits
    expect(h.session.hasEnded).toBe(false);
    h.translator.calls[0]!.succeed(); // primary finishes late but inside its budget; the extra never answers
    const started = Date.now();
    await ending;
    expect(Date.now() - started).toBeLessThan(1000); // about the grace (60 ms), not the 3 s primary budget
    const seg = h.session.segments[0]!;
    expect(seg.translation).toMatchObject({ status: 'done' });
    expect(seg.extraTranslations![0]).toMatchObject({ status: 'failed', language: 'de', error: { code: 'TRANSLATION_TIMEOUT' } });
  });

  it('ending: leftovers are failed with TRANSLATION_TIMEOUT per language; stored state is complete', async () => {
    const h = await withExtras({ config: { extraTargetLanguages: ['de'] }, timeouts: { translationDrainMs: 20, extraDrainMs: 20 } });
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

describe('a v2 connection resuming a v3 session sees notes in the primary languages only', () => {
  async function endedWithGermanNotes() {
    // The session asked for notes in en and in de; de is also an extra target language.
    const h = await withExtras({ notesLanguages: ['en', 'de'], config: { extraTargetLanguages: ['de'] }, env: { TRANSLATION_CONCURRENCY: '16' } });
    h.stt.current.final('Merhaba.', 'tr', 0, 1000);
    await tick();
    for (const call of h.translator.calls) call.succeed();
    await tick();
    await h.session.end('user');
    await h.session.settled();
    return h;
  }
  const v2Context = (h: Harness) => ({ extraLanguages: h.session.config.extraTargetLanguages ?? [], primaryNotesLanguage: h.session.config.notesLanguages[0] });

  it('config, snapshot variants and final notes carry no extra-only language; notes.ready/notes.status of it are dropped', async () => {
    const h = await endedWithGermanNotes();
    const v3 = h.sink.messages;
    expect(v3.some((m) => m.type === 'notes.ready' && m.notes.language === 'de')).toBe(true); // the v3 stream has it
    const v2 = v3.map((m) => toV2(m, v2Context(h))).filter((m) => m !== null);
    for (const m of v2) {
      if (m.type === 'notes.ready') expect(m.notes.language).toBe('en');
      if (m.type === 'notes.status' || m.type === 'session.ended') expect(m.notes.variants.map((v) => v.language)).toEqual(['en']);
      if (m.type === 'session.started') expect(m.config.notesLanguages).toEqual(['en']);
    }
    const sink = new CapturingSink();
    h.session.attach(sink);
    const snapshot = toV2(sink.ofType('session.snapshot')[0]!, v2Context(h)) as Extract<ServerMessageV3, { type: 'session.snapshot' }>;
    expect(snapshot.config.notesLanguages).toEqual(['en']);
    expect(snapshot.notes.variants.map((v) => v.language)).toEqual(['en']);
    expect(snapshot.finalNotes.map((n) => n.language)).toEqual(['en']);
    expect(JSON.stringify(snapshot)).not.toMatch(/"de"/);
    // the v3 snapshot still has both
    expect((sink.ofType('session.snapshot')[0] as typeof snapshot).config.notesLanguages).toEqual(['en', 'de']);
  });

  it('the primary notes language stays even when it is also an extra language', async () => {
    const h = await withExtras({ notesLanguages: ['de'], config: { extraTargetLanguages: ['de'] } });
    const sink = new CapturingSink();
    h.session.attach(sink);
    const snapshot = toV2(sink.ofType('session.snapshot')[0]!, v2Context(h)) as Extract<ServerMessageV3, { type: 'session.snapshot' }>;
    expect(snapshot.config.notesLanguages).toEqual(['de']);
    expect(snapshot.notes.variants.map((v) => v.language)).toEqual(['de']);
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
