import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { DEFAULT_TURN_GAP_MS, TokenAssembler, isSelfContainedReply, majoritySpeaker, resolveSpeakers } from '../src/stt/soniox/assembler';
import type { AssemblerEvent } from '../src/stt/soniox/assembler';
import type { SonioxToken } from '../src/stt/soniox/messages';

const mk = (text: string, start: number, end: number, speaker: string | undefined, isFinal: boolean): SonioxToken => ({
  text, start_ms: start, end_ms: end, confidence: 0.9, is_final: isFinal, language: 'en',
  ...(speaker !== undefined ? { speaker } : {}),
});
const fin = (t: string, s: number, e: number, sp?: string) => mk(t, s, e, sp, true);
const nf = (t: string, s: number, e: number, sp?: string) => mk(t, s, e, sp, false);
const END: SonioxToken = { text: '<end>', is_final: true };
const FIN: SonioxToken = { text: '<fin>', is_final: true };

const run = (messages: SonioxToken[][], options?: ConstructorParameters<typeof TokenAssembler>[0]) => {
  const a = new TokenAssembler(options);
  return messages.flatMap((m) => a.push(m));
};
const finals = (ev: AssemblerEvent[]) => ev.filter((e) => e.type === 'final').map((e) => e.event);
const partials = (ev: AssemblerEvent[]) => ev.filter((e) => e.type === 'partial').map((e) => e.event);

describe('speaker fixtures (synthetic, shaped like Soniox output)', () => {
  const dir = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures');
  const files = readdirSync(dir).filter((f) => f.startsWith('speakers-') && f.endsWith('.json'));
  it('has fixture files', () => expect(files.length).toBeGreaterThanOrEqual(2));
  for (const file of files) {
    const fixture = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
      name: string;
      messages: { tokens: SonioxToken[] }[];
      expected: AssemblerEvent[];
    };
    it(`${file}: ${fixture.name}`, () => {
      expect(run(fixture.messages.map((m) => m.tokens))).toEqual(fixture.expected);
    });
  }
});

describe('assembler: speakers', () => {
  it('a run of another speaker of >= 500 ms splits the segment before the run', () => {
    const ev = run([[fin('Okay', 0, 400, '1'), fin(' then', 400, 800, '1'), fin(' I', 900, 1100, '2'), fin(' will', 1100, 1400, '2')]]);
    expect(finals(ev)).toEqual([
      { text: 'Okay then', language: 'en', startMs: 0, endMs: 800, confidence: 0.9, speaker: '1' },
    ]);
    // the run stays open and shows as the next partial, with its own speaker
    expect(partials(ev).at(-1)).toMatchObject({ text: 'I will', speaker: '2', startMs: 900 });
  });

  it('a run of 499 ms does not split, 500 ms does', () => {
    const a = run([[fin('a', 0, 600, '1'), fin(' b', 600, 800, '2'), fin(' c', 800, 1099, '2')]]);
    expect(finals(a)).toHaveLength(0);
    const b = run([[fin('a', 0, 600, '1'), fin(' b', 600, 800, '2'), fin(' c', 800, 1100, '2')]]);
    expect(finals(b)).toHaveLength(1);
  });

  it('a leading short run (< 500 ms) followed by a long run of another speaker is absorbed: one segment, the long run speaker', () => {
    const ev = run([[fin('Uh', 0, 300, '1'), fin(' so', 300, 700, '2'), fin(' we', 700, 1000, '2'), fin(' ship', 1000, 1400, '2'), fin('.', 1400, 1410)]]);
    expect(finals(ev)).toEqual([
      { text: 'Uh so we ship.', language: 'en', startMs: 0, endMs: 1410, confidence: 0.9, speaker: '2' },
    ]);
  });

  it('absorption also covers several short leading flips and shows the long speaker in the partial', () => {
    const ev = run([[fin('A', 0, 200, '1'), fin(' b', 200, 400, '3'), fin(' c', 400, 1000, '2')]]);
    expect(finals(ev)).toHaveLength(0);
    expect(partials(ev).at(-1)).toMatchObject({ text: 'A b c', speaker: '2' });
    const closed = run([[fin('A', 0, 200, '1'), fin(' b', 200, 400, '3'), fin(' c', 400, 1000, '2'), END]]);
    expect(finals(closed)).toMatchObject([{ text: 'A b c', speaker: '2' }]);
  });

  it('a leading run of exactly 500 ms is a real run and does split', () => {
    const ev = run([[fin('Hey', 0, 500, '1'), fin(' you', 500, 1000, '2'), fin(' there', 1000, 1100, '2')]]);
    expect(finals(ev).map((f) => [f.text, f.speaker])).toEqual([['Hey', '1']]);
  });

  it('a genuine short interjection between two long runs of the same speaker does not split', () => {
    const ev = run([[fin('We', 0, 700, '1'), fin(' mm', 700, 900, '2'), fin(' agree', 900, 1700, '1'), fin('.', 1700, 1710), END]]);
    expect(finals(ev)).toEqual([
      { text: 'We mm agree.', language: 'en', startMs: 0, endMs: 1710, confidence: 0.9, speaker: '1' },
    ]);
  });

  it('an unlabeled first token does not disable splitting: first run = first defined label', () => {
    const ev = run([[
      fin('Um', 0, 100),
      fin(' hello', 100, 3100, '1'),
      fin(' there', 3100, 6100, '2'),
    ]]);
    expect(finals(ev).map((f) => [f.text, f.speaker])).toEqual([['Um hello', '1']]);
    expect(partials(ev).at(-1)).toMatchObject({ text: 'there', speaker: '2' });
    const closed = run([[fin('Um', 0, 100), fin(' hello', 100, 3100, '1'), fin(' there', 3100, 6100, '2'), END]]);
    expect(finals(closed).map((f) => [f.text, f.speaker])).toEqual([['Um hello', '1'], ['there', '2']]);
  });

  it('a short flip inside a segment does not split and the majority speaker wins', () => {
    const ev = run([[fin('Yes', 0, 500, '1'), fin(' but', 500, 700, '2'), fin(' maybe', 700, 1300, '1'), fin('.', 1300, 1310), END]]);
    expect(finals(ev)).toEqual([
      { text: 'Yes but maybe.', language: 'en', startMs: 0, endMs: 1310, confidence: 0.9, speaker: '1' },
    ]);
  });

  it('a short flip at the end of a segment stays in it (each kind of close)', () => {
    const tail = [fin('Right', 0, 600, '1'), fin(' so', 600, 1100, '1'), fin(' ok', 1100, 1300, '2')];
    for (const closer of [END, FIN]) {
      const out = finals(run([[...tail, closer]]));
      expect(out).toHaveLength(1);
      expect(out[0]).toMatchObject({ text: 'Right so ok', speaker: '1' });
    }
    const a = new TokenAssembler();
    a.push(tail);
    expect(finals(a.flush(true))[0]).toMatchObject({ text: 'Right so ok', speaker: '1' });
  });

  it('majority is by audio duration, not token count; ties go to the first speaker seen', () => {
    const long = [fin('Hello', 0, 100, '1'), fin(' there', 100, 150, '1'), fin(' my', 150, 190, '1'), fin(' friend', 190, 600, '2'), END];
    expect(finals(run([long]))[0]).toMatchObject({ speaker: '2' });
    expect(majoritySpeaker([fin('a', 0, 100, '1'), fin('b', 100, 200, '2')])).toBe('1');
    expect(majoritySpeaker([fin('a', 0, 100, '2'), fin('b', 100, 200, '1')])).toBe('2');
  });

  it('a token without a label inherits the previous speaker; a leading one stays unlabelled', () => {
    expect(resolveSpeakers([fin('a', 0, 1), fin('b', 1, 2, '2'), fin('.', 2, 3)])).toEqual([undefined, '2', '2']);
    const ev = run([[fin('Hi', 0, 400, '3'), fin('.', 400, 410)]]);
    expect(finals(ev)[0]).toMatchObject({ text: 'Hi.', speaker: '3' });
  });

  it('labels longer than 16 characters or not strings are ignored', () => {
    const odd = { ...fin('x', 0, 100), speaker: 'x'.repeat(17) } as SonioxToken;
    const num = { ...fin('y', 100, 200), speaker: 1 } as unknown as SonioxToken;
    expect(majoritySpeaker([odd, num])).toBeUndefined();
    expect(finals(run([[odd, num, END]]))[0]).not.toHaveProperty('speaker');
  });

  it('the partial speaker is the majority of pending finals plus the non-final tail', () => {
    const ev = run([
      [fin('One', 0, 300, '1'), nf(' two', 300, 1300, '2')],
      [fin(' two', 300, 1300, '2'), nf(' three', 1300, 1400, '1')],
    ]);
    expect(partials(ev).map((p) => p.speaker)).toEqual(['2', '2']);
  });

  it('partial labels may flip between revisions; only the final settles it', () => {
    const ev = run([
      [nf('Good', 0, 400, '2')],
      [nf('Good', 0, 400, '1'), nf(' morning', 400, 800, '1')],
      [fin('Good', 0, 400, '1'), fin(' morning', 400, 800, '1'), fin('.', 800, 810), END],
    ]);
    expect(partials(ev).map((p) => p.speaker)).toEqual(['2', '1']);
    expect(finals(ev)[0]).toMatchObject({ speaker: '1' });
  });

  it('final comes before the partial of the next segment, partial carries the next speaker', () => {
    const ev = run([[fin('Hi', 0, 400, '1'), fin('.', 400, 410), nf(' Hey', 600, 900, '2')]]);
    expect(ev.map((e) => e.type)).toEqual(['final', 'partial']);
    expect(partials(ev)[0]).toMatchObject({ text: 'Hey', speaker: '2' });
  });

  it('a split run that also ends a sentence closes both segments in order', () => {
    const ev = run([[fin('Sure', 0, 600, '1'), fin(' go', 600, 900, '2'), fin(' ahead', 900, 1400, '2'), fin('.', 1400, 1410)]]);
    expect(finals(ev).map((f) => [f.text, f.speaker])).toEqual([['Sure', '1'], ['go ahead.', '2']]);
  });

  it('comma split, hard cut and abbreviations behave as without labels', () => {
    const comma = [fin('Well', 0, 4000, '1'), fin(' then', 4000, 8000, '1'), fin(',', 8000, 8100, '1'), fin(' ok', 8200, 8600, '1')];
    expect(finals(run([comma])).map((f) => f.text)).toEqual(['Well then,']);
    const cut = [fin('One', 0, 6000, '1'), fin(' two', 6000, 12_000, '1'), fin(' three', 15_500, 16_000, '1')];
    expect(finals(run([cut])).map((f) => f.text)).toEqual(['One two']);
    const abbr = [fin('Ask', 0, 300, '1'), fin(' Dr.', 300, 600, '1'), fin(' Kaya', 600, 900, '1'), END];
    expect(finals(run([abbr])).map((f) => f.text)).toEqual(['Ask Dr. Kaya']);
  });

  it('streams without labels give events with no speaker key at all', () => {
    const ev = run([[nf('Hi', 0, 300)], [fin('Hi', 0, 300), fin('.', 300, 310), nf(' Yo', 400, 600)], [fin(' Yo', 400, 600), END]]);
    for (const e of ev) expect(Object.keys(e.event)).not.toContain('speaker');
    expect(finals(ev)).toEqual([
      { text: 'Hi.', language: 'en', startMs: 0, endMs: 310, confidence: 0.9 },
      { text: 'Yo', language: 'en', startMs: 400, endMs: 600, confidence: 0.9 },
    ]);
  });
});

describe('assembler: short replies after a pause (DEFAULT_TURN_GAP_MS)', () => {
  const head = [fin('That', 0, 400, '1'), fin(' is', 400, 700, '1'), fin(' the', 700, 900, '1'), fin(' plan', 900, 1300, '1')];

  it('the default gap is 650 ms', () => expect(DEFAULT_TURN_GAP_MS).toBe(650));

  it('a short answer of another speaker after a pause, at the end of a segment, is its own segment (each kind of close)', () => {
    // "...the plan" (1) [pause 700 ms] "Yes." (2, 300 ms) with no punctuation between the turns.
    const sentence = finals(run([[...head, fin(' Yes', 2000, 2300, '2'), fin('.', 2300, 2310)]]));
    expect(sentence.map((f) => [f.text, f.speaker, f.startMs, f.endMs])).toEqual([
      ['That is the plan', '1', 0, 1300],
      ['Yes.', '2', 2000, 2310],
    ]);
    for (const closer of [END, FIN]) {
      const out = finals(run([[...head, fin(' tamam', 2000, 2300, '2'), closer]]));
      expect(out.map((f) => [f.text, f.speaker])).toEqual([['That is the plan', '1'], ['tamam', '2']]);
    }
    const a = new TokenAssembler();
    a.push([...head, fin(' HAYIR', 2000, 2300, '2')]);
    expect(finals(a.flush(true)).map((f) => f.speaker)).toEqual(['1', '2']);
  });

  it('reported case: "[1] We ship on / [2] Friday." stays one segment (not a short answer)', () => {
    const ev = run([[fin('We', 0, 300, '1'), fin(' ship', 300, 600, '1'), fin(' on', 600, 800, '1'), fin(' Friday', 1500, 1900, '2'), fin('.', 1900, 1910)]]);
    expect(finals(ev).map((f) => [f.text, f.speaker])).toEqual([['We ship on Friday.', '1']]);
  });

  it('reported case: "[1] I think / [2] maybe / [1] we should ship." stays one segment', () => {
    const ev = run([[
      fin('I', 0, 200, '1'), fin(' think', 200, 600, '1'),
      fin(' maybe', 1300, 1700, '2'),
      fin(' we', 2400, 2600, '1'), fin(' should', 2600, 2900, '1'), fin(' ship', 2900, 3300, '1'), fin('.', 3300, 3310),
    ]]);
    expect(finals(ev).map((f) => [f.text, f.speaker])).toEqual([['I think maybe we should ship.', '1']]);
  });

  it('fast exchange without punctuation: "[1] You ride a bike / [2] yes / [1] really?" still splits', () => {
    const ev = run([[
      fin('You', 0, 200, '1'), fin(' ride', 200, 400, '1'), fin(' a', 400, 500, '1'), fin(' bike', 500, 800, '1'),
      fin(' yes', 1500, 1650, '2'),
      fin(' really', 2350, 2750, '1'), fin('?', 2750, 2760),
    ]]);
    expect(finals(ev).map((f) => [f.text, f.speaker])).toEqual([['You ride a bike', '1'], ['yes', '2'], ['really?', '1']]);
  });

  it('a short answer needs the pause: below the gap, or without a pause, it stays in the segment', () => {
    const below = finals(run([[...head, fin(' yes', 1900, 2200, '2'), fin('.', 2200, 2210)]])); // 600 ms < 650 ms
    expect(below.map((f) => [f.text, f.speaker])).toEqual([['That is the plan yes.', '1']]);
    const none = finals(run([[...head, fin(' yes', 1300, 1600, '2'), fin('.', 1600, 1610)]]));
    expect(none).toHaveLength(1);
  });

  it('a mid-segment interjection needs a pause on both sides', () => {
    const onlyBefore = run([[fin('We', 0, 700, '1'), fin(' yes', 1400, 1600, '2'), fin(' agree', 1600, 2400, '1'), fin('.', 2400, 2410)]]);
    expect(finals(onlyBefore).map((f) => [f.text, f.speaker])).toEqual([['We yes agree.', '1']]);
    const onlyAfter = run([[fin('We', 0, 700, '1'), fin(' yes', 700, 900, '2'), fin(' agree', 1600, 2400, '1'), fin('.', 2400, 2410)]]);
    expect(finals(onlyAfter).map((f) => [f.text, f.speaker])).toEqual([['We yes agree.', '1']]);
  });

  it('a run that starts inside a word (no leading space) is never a turn, even after a gap', () => {
    const out = finals(run([[fin('Ye', 0, 400, '1'), fin('s', 400, 800, '1'), fin('okay', 1600, 1800, '2'), fin('.', 1800, 1810)]]));
    expect(out).toHaveLength(1);
  });

  it('a short leading answer after a pause is not absorbed; an ordinary leading word still is', () => {
    const answer = run([[fin('Right', 0, 300, '1'), fin(' so', 1000, 1400, '2'), fin(' we', 1400, 1700, '2'), fin(' ship', 1700, 2100, '2'), fin('.', 2100, 2110)]]);
    expect(finals(answer).map((f) => [f.text, f.speaker])).toEqual([['Right', '1'], ['so we ship.', '2']]);
    const word = run([[fin('Then', 0, 300, '1'), fin(' so', 1000, 1400, '2'), fin(' we', 1400, 1700, '2'), fin(' ship', 1700, 2100, '2'), fin('.', 2100, 2110)]]);
    expect(finals(word).map((f) => [f.text, f.speaker])).toEqual([['Then so we ship.', '2']]);
  });

  it('turnGapMs 0 / Infinity disable the rule (old behaviour)', () => {
    for (const turnGapMs of [0, Infinity, -5]) {
      const out = finals(run([[...head, fin(' Yes', 2000, 2300, '2'), fin('.', 2300, 2310)]], { turnGapMs }));
      expect(out.map((f) => [f.text, f.speaker])).toEqual([['That is the plan Yes.', '1']]);
    }
  });
});

describe('isSelfContainedReply', () => {
  const toks = (text: string) => text.split(/(?= )/u).map((t, i) => fin(t, i * 100, i * 100 + 90));
  it('short answers in English and Turkish, any case, at most 3 words', () => {
    for (const t of ['Yes', 'okay, sure.', 'Evet', 'HAYIR', 'RIGHT', 'mm-hmm', 'tamam tamam', 'sağ ol']) expect(isSelfContainedReply(toks(t), false), t).toBe(true);
    for (const t of ['Friday.', 'maybe', 'oh no', 'yes yes yes yes', '...', '']) expect(isSelfContainedReply(toks(t), false), t).toBe(false);
  });
  it('sentence punctuation counts only when asked (mid-segment)', () => {
    expect(isSelfContainedReply(toks('Sounds good.'), true)).toBe(true);
    expect(isSelfContainedReply(toks('Sounds good.'), false)).toBe(false);
  });
});
