import { describe, expect, it } from 'vitest';
import type { MockFaults, SttFinalEvent, SttPartialEvent, SttStreamOptions } from '@p01/shared';
import { AUDIO_FORMAT } from '@p01/shared';
import { MockSttProvider } from '../src/stt/mock/mock-stt-provider';
import { scriptSpeaker } from '../src/stt/mock/script';
import { parseMockFaults } from '../src/env';

const OPTIONS: SttStreamOptions = {
  languageHints: ['tr', 'en'],
  audio: AUDIO_FORMAT,
  maxEndpointDelayMs: 1000,
  clientReferenceId: 'sess-spk',
};
const FRAME = new Uint8Array(3200); // 100 ms

async function open(provider: MockSttProvider, options: SttStreamOptions) {
  const partials: SttPartialEvent[] = [];
  const finals: SttFinalEvent[] = [];
  const stream = await provider.openStream(options, {
    onPartial: (e) => partials.push(e),
    onFinal: (e) => finals.push(e),
    onClose: () => undefined,
  });
  return { stream, partials, finals };
}

async function feed(stream: { write(p: Uint8Array): void }, ms: number) {
  for (let i = 0; i < ms / 100; i++) stream.write(FRAME);
  await Promise.resolve();
  await Promise.resolve();
}

const withDiarization = (faults: MockFaults = {}) => ({
  provider: new MockSttProvider({ faults }),
  options: { ...OPTIONS, diarization: true } satisfies SttStreamOptions,
});

describe('mock STT speakers', () => {
  it('the true speaker alternates every two script sentences', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 7].map(scriptSpeaker)).toEqual(['A', 'A', 'B', 'B', 'A', 'A', 'B', 'B']);
  });

  it('labels are 1,1,2,2,1 for the first five sentences of a stream', async () => {
    const { provider, options } = withDiarization();
    const s = await open(provider, options);
    await feed(s.stream, 15_000);
    expect(s.finals.map((f) => f.speaker)).toEqual(['1', '1', '2', '2', '1']);
  });

  it('partials carry the label of their sentence', async () => {
    const { provider, options } = withDiarization();
    const s = await open(provider, options);
    await feed(s.stream, 12_000);
    const bySentence = [0, 1, 2, 3].map((i) =>
      new Set(s.partials.filter((p) => p.startMs === i * 3000).map((p) => p.speaker)),
    );
    expect(bySentence.map((set) => [...set])).toEqual([['1'], ['1'], ['2'], ['2']]);
  });

  it('diarization off or absent: no speaker anywhere, events deep-equal', async () => {
    const run = async (diarization: boolean | undefined) => {
      const provider = new MockSttProvider();
      const o = diarization === undefined ? OPTIONS : { ...OPTIONS, diarization };
      const s = await open(provider, o);
      await feed(s.stream, 9000);
      return { partials: s.partials, finals: s.finals };
    };
    const absent = await run(undefined);
    expect(await run(false)).toEqual(absent);
    for (const e of [...absent.partials, ...absent.finals]) expect(Object.keys(e)).not.toContain('speaker');
  });

  it('the fault has no effect without diarization', async () => {
    const provider = new MockSttProvider({ faults: { sttSpeakerFlipEvery: 1 } });
    const s = await open(provider, OPTIONS);
    await feed(s.stream, 6000);
    for (const e of [...s.partials, ...s.finals]) expect(Object.keys(e)).not.toContain('speaker');
  });

  it('a new stream restarts the numbering: a stream opened after a drop that starts with B gives B="1"', async () => {
    const { provider, options } = withDiarization({ sttDropAfterMs: 6500 });
    const first = await open(provider, options);
    await feed(first.stream, 7000);
    expect(first.finals.map((f) => f.speaker)).toEqual(['1', '1']); // sentences 0 and 1, both A
    const second = await open(provider, options); // continues at sentence 2, the first B
    await feed(second.stream, 9000);
    expect(second.finals.map((f) => f.speaker)).toEqual(['1', '1', '2']); // B, B, A
  });

  it('sttSpeakerFlipEvery: the first half of partials of every Nth sentence shows the other label, the final is true', async () => {
    const { provider, options } = withDiarization({ sttSpeakerFlipEvery: 2 });
    const s = await open(provider, options);
    await feed(s.stream, 12_000);
    const partialsOf = (i: number) => s.partials.filter((p) => p.startMs === i * 3000).map((p) => p.speaker);
    expect(partialsOf(0)).toEqual(Array(9).fill('1')); // sentence 1 of the stream: not flipped
    // sentence 2 (A): steps 1..5 show B's (not yet seen) label, 6..9 the true one
    expect(partialsOf(1)).toEqual(['2', '2', '2', '2', '2', '1', '1', '1', '1']);
    expect(partialsOf(2)).toEqual(Array(9).fill('2')); // sentence 3 (B): not flipped
    // sentence 4 (B): flipped to A's label
    expect(partialsOf(3)).toEqual(['1', '1', '1', '1', '1', '2', '2', '2', '2']);
    expect(s.finals.map((f) => f.speaker)).toEqual(['1', '1', '2', '2']); // finals always true
  });

  it('a flip on the very first sentence shows a label that is not the true one', async () => {
    const { provider, options } = withDiarization({ sttSpeakerFlipEvery: 1 });
    const s = await open(provider, options);
    await feed(s.stream, 3000);
    expect(s.partials[0]?.speaker).toBe('2');
    expect(s.partials[8]?.speaker).toBe('1');
    expect(s.finals[0]?.speaker).toBe('1');
  });

  it('flips count sentences per stream, not per session', async () => {
    const { provider, options } = withDiarization({ sttSpeakerFlipEvery: 2, sttDropAfterMs: 3500 });
    const first = await open(provider, options);
    await feed(first.stream, 4000);
    const second = await open(provider, options); // starts at sentence index 1; its 2nd sentence (index 2) is flipped
    await feed(second.stream, 6000);
    const flipped = second.partials.filter((p) => p.startMs === 3000).map((p) => p.speaker);
    // stream numbering: sentence index 1 is A -> "1"; index 2 is B -> flip shows A's label "1" first, then true "2"
    expect(flipped).toEqual(['1', '1', '1', '1', '1', '2', '2', '2', '2']);
    expect(second.finals.map((f) => f.speaker)).toEqual(['1', '2']);
  });

  it('finalize() and end() deliver the true label of the open sentence', async () => {
    const { provider, options } = withDiarization({ sttSpeakerFlipEvery: 1 });
    const s = await open(provider, options);
    await feed(s.stream, 900); // 3 partial steps, all flipped
    s.stream.finalize();
    await feed(s.stream, 0);
    expect(s.finals.map((f) => f.speaker)).toEqual(['1']);
    await s.stream.end();
  });
});

describe('MOCK_FAULTS sttSpeakerFlipEvery', () => {
  it('accepts a positive integer', () => {
    expect(parseMockFaults('{"sttSpeakerFlipEvery":3}')).toEqual({ sttSpeakerFlipEvery: 3 });
  });
  it('rejects zero, negatives, fractions and non-numbers', () => {
    for (const bad of ['0', '-1', '1.5', '"2"', 'null', 'true']) {
      expect(() => parseMockFaults(`{"sttSpeakerFlipEvery":${bad}}`), bad).toThrow(/sttSpeakerFlipEvery/);
    }
  });
});
