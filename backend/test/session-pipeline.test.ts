import { describe, expect, it } from 'vitest';
import { DEGRADED_AFTER_FAILURES, DOWN_AFTER_FAILURES } from '../src/session/session';
import { err, openHarness, tick } from './helpers/fakes';

describe('STT options', () => {
  it('passes language hints (bidirectional vs one-way), audio format, endpoint delay and reference id', async () => {
    const bi = await openHarness({ env: { STT_MAX_ENDPOINT_DELAY_MS: '800' } });
    expect(bi.stt.openOptions[0]).toMatchObject({
      languageHints: ['tr', 'en'],
      audio: { encoding: 'pcm_s16le', sampleRate: 16000, channels: 1 },
      maxEndpointDelayMs: 800,
      clientReferenceId: bi.session.id,
    });
    const one = await openHarness({ config: { bidirectional: false } });
    expect(one.stt.openOptions[0]!.languageHints).toEqual(['tr']);
  });

  it('forwards audio to the stream and counts milliseconds', async () => {
    const h = await openHarness();
    h.session.writeAudio(new Uint8Array(3200));
    h.session.writeAudio(new Uint8Array(1600));
    expect(h.stt.current.written).toHaveLength(2);
    expect(h.session.audioMsReceived).toBe(150);
  });
});

describe('partials and finals', () => {
  it('allocates seg-000001 on the first non-empty partial and increments revisions', async () => {
    const h = await openHarness();
    h.stt.current.partial('Mer', 'tr', 100);
    h.stt.current.partial('Merhaba ben', 'tr', 100);
    const partials = h.sink.ofType('transcript.partial');
    expect(partials).toEqual([
      { type: 'transcript.partial', segmentId: 'seg-000001', revision: 1, text: 'Mer', language: 'tr', startMs: 100 },
      { type: 'transcript.partial', segmentId: 'seg-000001', revision: 2, text: 'Merhaba ben', language: 'tr', startMs: 100 },
    ]);
  });

  it('final reuses the partial id; the next partial gets the next id with revision restarting at 1', async () => {
    const h = await openHarness();
    h.stt.current.partial('Merhaba', 'tr', 0);
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 1500);
    h.stt.current.partial('Next', 'en', 1500);
    const types = h.sink.types;
    expect(types.slice(0, 3)).toEqual(['transcript.partial', 'transcript.final', 'transcript.partial']);
    const final = h.sink.ofType('transcript.final')[0]!.segment;
    expect(final).toMatchObject({
      id: 'seg-000001',
      index: 0,
      text: 'Merhaba dünya.',
      language: 'tr',
      startMs: 0,
      endMs: 1500,
      source: 'mic',
      translation: { status: 'pending', language: 'en', text: null },
    });
    expect(Date.parse(final.finalizedAt)).not.toBeNaN();
    expect(h.sink.ofType('transcript.partial')[1]).toMatchObject({ segmentId: 'seg-000002', revision: 1 });
  });

  it('a final without any partial still allocates an id; indices are sequential', async () => {
    const h = await openHarness();
    h.stt.current.final('Bir.', 'tr', 0, 500);
    h.stt.current.final('İki.', 'tr', 500, 1000);
    const segs = h.sink.ofType('transcript.final').map((m) => m.segment);
    expect(segs.map((s) => [s.id, s.index])).toEqual([
      ['seg-000001', 0],
      ['seg-000002', 1],
    ]);
  });

  it('an empty partial clears the display and keeps the id for reuse', async () => {
    const h = await openHarness();
    h.stt.current.partial('Hello', 'en');
    h.stt.current.partial('', null);
    h.stt.current.partial('Hello again', 'en');
    h.stt.current.final('Hello again.', 'en');
    const partials = h.sink.ofType('transcript.partial');
    expect(partials.map((p) => [p.segmentId, p.revision, p.text])).toEqual([
      ['seg-000001', 1, 'Hello'],
      ['seg-000001', 2, ''],
      ['seg-000001', 3, 'Hello again'],
    ]);
    expect(h.sink.ofType('transcript.final')[0]!.segment.id).toBe('seg-000001');
  });

  it('an empty partial with nothing open sends nothing; an empty final is ignored', async () => {
    const h = await openHarness();
    h.stt.current.partial('', null);
    h.stt.current.final('   ', 'tr');
    expect(h.sink.messages).toEqual([]);
    expect(h.session.segments).toHaveLength(0);
  });

  it('keeps the open partial in session state until it is final', async () => {
    const h = await openHarness();
    h.stt.current.partial('abc', 'tr', 7);
    expect(h.session.partial).toMatchObject({ segmentId: 'seg-000001', text: 'abc', startMs: 7 });
    h.stt.current.final('abc.', 'tr', 7, 70);
    expect(h.session.partial).toBeNull();
  });

  it('processes a trailing final while no client is attached', async () => {
    const h = await openHarness();
    h.stt.current.onEndEmit = () => h.stt.current.final('Offline.', 'tr');
    h.session.detach();
    expect(h.session.segments).toHaveLength(1);
    expect(h.sink.messages).toEqual([]);
  });
});

describe('translation dispatch', () => {
  it('bidirectional: tr -> en and en -> tr, with the detected language as source hint', async () => {
    const h = await openHarness({ env: { TRANSLATION_CONCURRENCY: '16' } });
    h.stt.current.final('Merhaba.', 'tr');
    h.stt.current.final('Hello.', 'en');
    h.stt.current.final('Hallo.', 'de');
    h.stt.current.final('???', null);
    await tick();
    expect(h.translator.calls.map((c) => [c.request.sourceLanguage, c.request.targetLanguage])).toEqual([
      ['tr', 'en'],
      ['en', 'tr'],
      ['de', 'en'],
      [null, 'en'],
    ]);
    expect(h.sink.ofType('transcript.final').map((m) => m.segment.translation!.language)).toEqual(['en', 'tr', 'en', 'en']);
  });

  it('one-way: segments already in the target language are skipped and never translated', async () => {
    const h = await openHarness({ config: { bidirectional: false } });
    h.stt.current.final('Hello there.', 'en');
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    expect(h.sink.ofType('transcript.final')[0]!.segment.translation).toEqual({ status: 'skipped', language: 'en', text: null });
    expect(h.translator.calls).toHaveLength(1);
    expect(h.translator.calls[0]!.request.segmentId).toBe('seg-000002');
  });

  it('sends transcript.final before any translation message', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[0]!.options.onPartial?.('Hel');
    h.translator.calls[0]!.succeed();
    await tick();
    expect(h.sink.types).toEqual(['transcript.final', 'translation.partial', 'translation.final']);
  });

  it('streams translation.partial (full text so far) then translation.final with timings', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba dünya.', 'tr', 0, 100);
    await tick();
    const call = h.translator.calls[0]!;
    call.options.onPartial?.('Hello');
    call.options.onPartial?.('Hello world');
    await tick(20);
    call.succeed('Hello world.');
    await tick();

    expect(h.sink.ofType('translation.partial').map((m) => m.text)).toEqual(['Hello', 'Hello world']);
    const fin = h.sink.ofType('translation.final')[0]!;
    expect(fin).toMatchObject({ segmentId: 'seg-000001', language: 'en', text: 'Hello world.' });
    expect(fin.translationMs).toBeGreaterThanOrEqual(15);
    expect(fin.pipelineMs).toBeGreaterThanOrEqual(0);
    expect(fin.pipelineMs).toBeLessThan(2000);
    expect(h.session.segments[0]!.translation).toEqual({ status: 'done', language: 'en', text: 'Hello world.' });
    expect(h.session.pipelineLatencies).toHaveLength(1);
  });

  it('pipelineMs = time since session start minus the segment end', async () => {
    const h = await openHarness();
    await tick(60);
    h.stt.current.final('Merhaba.', 'tr', 0, 20);
    await tick();
    h.translator.calls[0]!.succeed();
    await tick();
    const { pipelineMs } = h.sink.ofType('translation.final')[0]!;
    expect(pipelineMs).toBeGreaterThanOrEqual(35);
    expect(pipelineMs).toBeLessThan(500);
  });

  it('runs at most TRANSLATION_CONCURRENCY translations at once; results may complete out of order', async () => {
    const h = await openHarness({ env: { TRANSLATION_CONCURRENCY: '3' } });
    for (let i = 1; i <= 5; i++) h.stt.current.final(`Cümle ${i}.`, 'tr', i * 100, i * 100 + 50);
    await tick();
    expect(h.translator.calls).toHaveLength(3);

    h.translator.calls[2]!.succeed(); // seg 3 finishes first
    await tick();
    expect(h.translator.calls).toHaveLength(4); // seg 4 started
    h.translator.calls[0]!.succeed();
    h.translator.calls[1]!.succeed();
    h.translator.calls[3]!.succeed();
    await tick();
    h.translator.calls[4]!.succeed();
    await tick();
    expect(h.sink.ofType('translation.final').map((m) => m.segmentId)).toEqual([
      'seg-000003',
      'seg-000001',
      'seg-000002',
      'seg-000004',
      'seg-000005',
    ]);
    expect(h.session.pendingTranslations).toBe(0);
  });

  it('passes up to 3 previous final segments as context, oldest first', async () => {
    const h = await openHarness({ env: { TRANSLATION_CONCURRENCY: '16' } });
    for (const t of ['Bir.', 'İki.', 'Üç.', 'Dört.', 'Beş.']) h.stt.current.final(t, 'tr');
    await tick();
    expect(h.translator.calls[0]!.request.context).toEqual([]);
    expect(h.translator.calls[1]!.request.context).toEqual([{ text: 'Bir.', language: 'tr' }]);
    expect(h.translator.calls[4]!.request.context.map((c) => c.text)).toEqual(['İki.', 'Üç.', 'Dört.']);
  });
});

describe('translation failures, retry and health', () => {
  it('sends translation.failed with the provider error and keeps the original', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[0]!.fail(err('TRANSLATION_TIMEOUT', true));
    await tick();
    expect(h.sink.ofType('translation.failed')[0]).toMatchObject({
      segmentId: 'seg-000001',
      error: { code: 'TRANSLATION_TIMEOUT', retryable: true },
    });
    expect(h.session.segments[0]).toMatchObject({ text: 'Merhaba.', translation: { status: 'failed', error: { code: 'TRANSLATION_TIMEOUT' } } });
  });

  it('unknown errors become a generic TRANSLATION_FAILED without leaking the message', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[0]!.fail(new Error('secret sk-ant-xyz upstream detail'));
    await tick();
    const failed = h.sink.ofType('translation.failed')[0]!;
    expect(failed.error.code).toBe('TRANSLATION_FAILED');
    expect(JSON.stringify(failed)).not.toContain('sk-ant');
  });

  it('translation.retry re-queues a failed segment and it can succeed', async () => {
    const h = await openHarness();
    h.stt.current.final('Merhaba.', 'tr');
    await tick();
    h.translator.calls[0]!.fail(err('TRANSLATION_FAILED', true));
    await tick();
    expect(h.session.retryTranslation('seg-000001')).toEqual({ ok: true });
    expect(h.session.segments[0]!.translation).toMatchObject({ status: 'pending', text: null });
    await tick();
    expect(h.translator.calls).toHaveLength(2);
    h.translator.calls[1]!.succeed('Hello.');
    await tick();
    expect(h.sink.ofType('translation.final')[0]).toMatchObject({ segmentId: 'seg-000001', text: 'Hello.' });
  });

  it('retry of an unknown, non-failed or non-retryable segment is INVALID_STATE', async () => {
    const h = await openHarness();
    h.stt.current.final('Bir.', 'tr');
    h.stt.current.final('İki.', 'tr');
    await tick();
    expect(h.session.retryTranslation('seg-000999')).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
    expect(h.session.retryTranslation('seg-000001')).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } }); // still pending
    h.translator.calls[1]!.fail(err('TRANSLATION_REFUSED', false));
    await tick();
    expect(h.session.retryTranslation('seg-000002')).toMatchObject({ ok: false, error: { code: 'INVALID_STATE' } });
  });

  it('degrades after 3 consecutive failures, goes down after 10, and recovers on the first success', async () => {
    const h = await openHarness({ env: { TRANSLATION_CONCURRENCY: '16' } });
    const statuses = () => h.sink.ofType('status').map((s) => s.translation);
    const failN = async (from: number, to: number) => {
      for (let i = from; i < to; i++) h.stt.current.final(`S${i}.`, 'tr');
      await tick();
      for (let i = from; i < to; i++) h.translator.calls[i]!.fail(err('TRANSLATION_FAILED', true));
      await tick();
    };
    await failN(0, DEGRADED_AFTER_FAILURES - 1);
    expect(statuses()).toEqual([]);
    await failN(DEGRADED_AFTER_FAILURES - 1, DEGRADED_AFTER_FAILURES);
    expect(statuses()).toEqual(['degraded']);
    await failN(DEGRADED_AFTER_FAILURES, DOWN_AFTER_FAILURES);
    expect(statuses()).toEqual(['degraded', 'down']);
    expect(h.session.translationHealth).toBe('down');

    h.stt.current.final('Recovery.', 'tr');
    await tick();
    h.translator.calls[DOWN_AFTER_FAILURES]!.succeed();
    await tick();
    expect(statuses()).toEqual(['degraded', 'down', 'ok']);
  });

  it('a success between failures resets the counter', async () => {
    const h = await openHarness({ env: { TRANSLATION_CONCURRENCY: '16' } });
    for (let i = 0; i < 5; i++) h.stt.current.final(`S${i}.`, 'tr');
    await tick();
    h.translator.calls[0]!.fail(err('TRANSLATION_FAILED', true));
    h.translator.calls[1]!.fail(err('TRANSLATION_FAILED', true));
    h.translator.calls[2]!.succeed();
    h.translator.calls[3]!.fail(err('TRANSLATION_FAILED', true));
    h.translator.calls[4]!.fail(err('TRANSLATION_FAILED', true));
    await tick();
    expect(h.session.translationHealth).toBe('ok');
  });

  it('refusals do not count towards health; an auth failure takes translation down at once', async () => {
    const h = await openHarness({ env: { TRANSLATION_CONCURRENCY: '16' } });
    for (let i = 0; i < 4; i++) h.stt.current.final(`R${i}.`, 'tr');
    await tick();
    for (let i = 0; i < 4; i++) h.translator.calls[i]!.fail(err('TRANSLATION_REFUSED', false));
    await tick();
    expect(h.session.translationHealth).toBe('ok');

    h.stt.current.final('Auth.', 'tr');
    await tick();
    h.translator.calls[4]!.fail(err('LLM_AUTH_FAILED', false));
    await tick();
    expect(h.session.translationHealth).toBe('down');
    expect(h.sink.ofType('status').at(-1)).toMatchObject({ translation: 'down' });
  });

  it('translation keeps being attempted for new segments while degraded', async () => {
    const h = await openHarness({ env: { TRANSLATION_CONCURRENCY: '16' } });
    for (let i = 0; i < 12; i++) h.stt.current.final(`S${i}.`, 'tr');
    await tick();
    expect(h.translator.calls).toHaveLength(12);
  });
});

describe('draft translations (TRANSLATE_PARTIALS)', () => {
  const longPartial = 'bir iki üç dört beş altı yedi';

  it('is off by default: partials are never translated', async () => {
    const h = await openHarness({ timeouts: { draftStableMs: 10 } });
    h.stt.current.partial(longPartial, 'tr');
    await tick(40);
    expect(h.translator.calls).toHaveLength(0);
  });

  it('translates a long, unchanged partial once and sends translation.draft with its revision', async () => {
    const h = await openHarness({ env: { TRANSLATE_PARTIALS: 'true' }, timeouts: { draftStableMs: 20 } });
    h.stt.current.partial('kısa', 'tr'); // too short
    h.stt.current.partial(longPartial, 'tr');
    await tick(50);
    expect(h.translator.calls).toHaveLength(1);
    expect(h.translator.calls[0]!.request).toMatchObject({ text: longPartial, sourceLanguage: 'tr', targetLanguage: 'en', segmentId: 'seg-000001' });
    h.translator.calls[0]!.succeed('one two three four five six seven');
    await tick();
    expect(h.sink.ofType('translation.draft')).toEqual([
      { type: 'translation.draft', segmentId: 'seg-000001', revision: 2, language: 'en', text: 'one two three four five six seven' },
    ]);
    await tick(60);
    expect(h.translator.calls).toHaveLength(1); // unchanged partial is not translated again
  });

  it('waits for the text to settle: every change restarts the timer', async () => {
    const h = await openHarness({ env: { TRANSLATE_PARTIALS: 'true' }, timeouts: { draftStableMs: 40 } });
    h.stt.current.partial(longPartial, 'tr');
    await tick(25);
    h.stt.current.partial(longPartial + ' sekiz', 'tr');
    await tick(25);
    expect(h.translator.calls).toHaveLength(0);
    await tick(40);
    expect(h.translator.calls).toHaveLength(1);
    expect(h.translator.calls[0]!.request.text).toContain('sekiz');
  });

  it('a final cancels the draft; a late draft result is dropped; one-way skips target-language partials', async () => {
    const h = await openHarness({ env: { TRANSLATE_PARTIALS: 'true' }, timeouts: { draftStableMs: 10 }, config: { bidirectional: false } });
    h.stt.current.partial('one two three four five six', 'en'); // already English: no draft in one-way mode
    await tick(30);
    expect(h.translator.calls).toHaveLength(0);

    h.stt.current.partial(longPartial, 'tr');
    await tick(30);
    expect(h.translator.calls).toHaveLength(1);
    h.stt.current.final(longPartial + '.', 'tr');
    h.translator.calls[0]!.succeed('late');
    await tick();
    expect(h.sink.ofType('translation.draft')).toEqual([]);
  });
});
