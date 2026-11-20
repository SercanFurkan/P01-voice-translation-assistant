import { describe, expect, it } from 'vitest';
import type { AudioFormat, SttCloseEvent, SttFinalEvent, SttPartialEvent, SttStreamOptions } from '@p01/shared';
import { AUDIO_FORMAT } from '@p01/shared';
import { MockSttProvider } from '../src/stt/mock/mock-stt-provider';
import { isProviderError } from '../src/errors';

const OPTIONS: SttStreamOptions = {
  languageHints: ['tr', 'en'],
  audio: AUDIO_FORMAT as AudioFormat,
  maxEndpointDelayMs: 1000,
};
const FRAME = new Uint8Array(3200); // 100 ms

type Ev = { t: 'partial'; e: SttPartialEvent } | { t: 'final'; e: SttFinalEvent } | { t: 'close'; e: SttCloseEvent };

async function open(provider = new MockSttProvider()) {
  const events: Ev[] = [];
  const stream = await provider.openStream(OPTIONS, {
    onPartial: (e) => events.push({ t: 'partial', e }),
    onFinal: (e) => events.push({ t: 'final', e }),
    onClose: (e) => events.push({ t: 'close', e }),
  });
  return { stream, events };
}

async function feed(stream: { write(p: Uint8Array): void }, ms: number) {
  for (let i = 0; i < ms / 100; i++) stream.write(FRAME);
  await Promise.resolve();
  await Promise.resolve();
}

describe('MockSttProvider', () => {
  it('has name "mock"', () => {
    expect(new MockSttProvider().name).toBe('mock');
  });

  it('emits a partial per ~300 ms and a final per 3 s, alternating TR/EN', async () => {
    const { stream, events } = await open();
    await feed(stream, 6000);
    const partials = events.filter((e) => e.t === 'partial');
    const finals = events.filter((e) => e.t === 'final');
    expect(partials).toHaveLength(18); // 9 per sentence
    expect(finals).toHaveLength(2);
    const [f1, f2] = finals.map((f) => (f as { e: SttFinalEvent }).e);
    expect(f1).toMatchObject({ language: 'tr', startMs: 0, endMs: 3000, confidence: 0.95 });
    expect(f2).toMatchObject({ language: 'en', startMs: 3000, endMs: 6000 });
    expect(f1?.text.length).toBeGreaterThan(10);
  });

  it('partials grow word by word and each final extends its last partial', async () => {
    const { stream, events } = await open();
    await feed(stream, 3000);
    const partials = events.filter((e) => e.t === 'partial').map((e) => (e as { e: SttPartialEvent }).e);
    for (let i = 1; i < partials.length; i++) {
      const prev = partials[i - 1]!.text;
      expect(partials[i]!.text.startsWith(prev)).toBe(true);
      expect(partials[i]!.startMs).toBe(0);
    }
    const final = events.find((e) => e.t === 'final') as { e: SttFinalEvent };
    expect(final.e.text.startsWith(partials[partials.length - 1]!.text)).toBe(true);
  });

  it('delivers final before any partial of the next segment', async () => {
    const { stream, events } = await open();
    await feed(stream, 4000);
    const finalIdx = events.findIndex((e) => e.t === 'final');
    const nextPartial = events.findIndex((e) => e.t === 'partial' && (e.e as SttPartialEvent).startMs === 3000);
    expect(finalIdx).toBeGreaterThan(-1);
    expect(nextPartial).toBeGreaterThan(finalIdx);
  });

  it('is deterministic across instances and independent of audio content or frame size', async () => {
    const a = await open();
    const b = await open();
    await feed(a.stream, 4000);
    b.stream.write(new Uint8Array(32 * 4000).fill(7)); // one big write of loud-ish bytes
    await Promise.resolve();
    expect(b.events).toEqual(a.events);
  });

  it('delivers events asynchronously, not inside write()', async () => {
    const { stream, events } = await open();
    stream.write(new Uint8Array(32 * 300));
    expect(events).toHaveLength(0);
    await Promise.resolve();
    expect(events).toHaveLength(1);
  });

  it('finalize() turns the open partial into a final and starts a new sentence', async () => {
    const { stream, events } = await open();
    await feed(stream, 900);
    stream.finalize();
    await feed(stream, 600);
    const finals = events.filter((e) => e.t === 'final').map((e) => (e as { e: SttFinalEvent }).e);
    expect(finals).toHaveLength(1);
    expect(finals[0]).toMatchObject({ startMs: 0, endMs: 900, language: 'tr' });
    const after = events
      .filter((e) => e.t === 'partial')
      .map((e) => (e as { e: SttPartialEvent }).e)
      .filter((p) => p.startMs === 900);
    expect(after.length).toBe(2);
    expect(after[0]?.language).toBe('en');
  });

  it('finalize() with nothing pending emits nothing', async () => {
    const { stream, events } = await open();
    stream.finalize();
    await Promise.resolve();
    expect(events).toHaveLength(0);
  });

  it('end() flushes the open sentence, closes exactly once with "completed", and resolves after onClose', async () => {
    const { stream, events } = await open();
    await feed(stream, 1200);
    await stream.end();
    const closes = events.filter((e) => e.t === 'close');
    expect(closes).toHaveLength(1);
    expect((closes[0] as { e: SttCloseEvent }).e).toEqual({ reason: 'completed' });
    expect(events[events.length - 1]?.t).toBe('close');
    expect(events.filter((e) => e.t === 'final')).toHaveLength(1);
    await stream.end(); // idempotent
    stream.write(FRAME); // ignored
    await Promise.resolve();
    expect(events.filter((e) => e.t === 'close')).toHaveLength(1);
  });

  it('abort() closes immediately with "completed" and no further events', async () => {
    const { stream, events } = await open();
    await feed(stream, 600);
    const before = events.length;
    stream.write(new Uint8Array(32 * 300));
    stream.abort();
    stream.abort();
    stream.write(FRAME);
    await Promise.resolve();
    await Promise.resolve();
    expect(events.length).toBe(before + 1);
    expect(events[events.length - 1]).toEqual({ t: 'close', e: { reason: 'completed' } });
  });

  describe('faults', () => {
    it('sttOpenError rejects every openStream with a ProviderError', async () => {
      const provider = new MockSttProvider({ faults: { sttOpenError: 'STT_AUTH_FAILED' } });
      for (let i = 0; i < 2; i++) {
        const err = await provider.openStream(OPTIONS, { onPartial() {}, onFinal() {}, onClose() {} }).catch((e) => e);
        expect(isProviderError(err)).toBe(true);
        expect(err).toMatchObject({ code: 'STT_AUTH_FAILED', retryable: false });
      }
    });

    it('sttDropAfterMs drops only the first stream, with STT_STREAM_DROPPED (retryable), exactly one onClose', async () => {
      const provider = new MockSttProvider({ faults: { sttDropAfterMs: 1000 } });
      const first = await open(provider);
      await feed(first.stream, 2000);
      const closes = first.events.filter((e) => e.t === 'close');
      expect(closes).toHaveLength(1);
      expect((closes[0] as { e: SttCloseEvent }).e).toMatchObject({
        reason: 'error',
        error: { code: 'STT_STREAM_DROPPED', retryable: true },
      });
      // nothing after close
      expect(first.events[first.events.length - 1]?.t).toBe('close');
      // events up to the drop are delivered
      expect(first.events.some((e) => e.t === 'partial')).toBe(true);

      const second = await open(provider);
      await feed(second.stream, 3000);
      expect(second.events.filter((e) => e.t === 'close')).toHaveLength(0);
      expect(second.events.filter((e) => e.t === 'final')).toHaveLength(1);
    });
  });
});
