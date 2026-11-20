import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { TokenAssembler, averageConfidence, joinText, majorityLanguage } from '../src/stt/soniox/assembler';
import type { AssemblerEvent } from '../src/stt/soniox/assembler';
import type { SonioxToken } from '../src/stt/soniox/messages';

/* Token builders */
const fin = (text: string, start: number, end: number, lang = 'en', conf = 0.9): SonioxToken => ({
  text, start_ms: start, end_ms: end, confidence: conf, is_final: true, language: lang,
});
const nf = (text: string, start: number, end: number, lang = 'en', conf = 0.9): SonioxToken => ({
  text, start_ms: start, end_ms: end, confidence: conf, is_final: false, language: lang,
});
const END: SonioxToken = { text: '<end>', is_final: true };
const FIN: SonioxToken = { text: '<fin>', is_final: true };

function run(messages: SonioxToken[][], options?: ConstructorParameters<typeof TokenAssembler>[0]) {
  const a = new TokenAssembler(options);
  return messages.flatMap((m) => a.push(m));
}
const finals = (events: AssemblerEvent[]) => events.filter((e) => e.type === 'final').map((e) => e.event);
const partials = (events: AssemblerEvent[]) => events.filter((e) => e.type === 'partial').map((e) => e.event);

/* ---- JSON fixtures (recorded-style streams) ---- */
describe('fixtures', () => {
  const dir = join(fileURLToPath(new URL('.', import.meta.url)), 'fixtures');
  const files = readdirSync(dir).filter((f) => f.startsWith('soniox-') && f.endsWith('.json'));
  it('has at least three fixture files', () => expect(files.length).toBeGreaterThanOrEqual(3));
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

/* ---- Inline cases ---- */
describe('TokenAssembler', () => {
  it('1. partial grows with each message; non-final tail is replaced, not appended', () => {
    const ev = run([
      [nf('Hello', 0, 300)],
      [nf('Hello', 0, 300), nf(' wor', 300, 450)],
      [nf('Hello', 0, 300), nf(' world', 300, 700)],
    ]);
    expect(partials(ev).map((p) => p.text)).toEqual(['Hello', 'Hello wor', 'Hello world']);
    expect(finals(ev)).toHaveLength(0);
  });

  it('2. identical consecutive partials are not re-emitted', () => {
    const ev = run([[nf('Hello', 0, 300)], [nf('Hello', 0, 300)]]);
    expect(partials(ev)).toHaveLength(1);
  });

  it('3. <end> closes everything pending, even without punctuation', () => {
    const ev = run([[fin('Bugün', 0, 300, 'tr'), fin(' hava', 300, 600, 'tr'), END]]);
    expect(finals(ev)).toEqual([
      { text: 'Bugün hava', language: 'tr', startMs: 0, endMs: 600, confidence: 0.9 },
    ]);
  });

  it('4. <fin> closes pending finals too', () => {
    const ev = run([[fin('Evet', 0, 300, 'tr'), FIN]]);
    expect(finals(ev)).toHaveLength(1);
  });

  it('5. punctuation . ? ! … in final tokens splits immediately', () => {
    for (const mark of ['.', '?', '!', '…']) {
      const ev = run([[fin('Tamam', 0, 300, 'tr'), fin(mark, 300, 320, 'tr'), fin(' Devam', 400, 700, 'tr')]]);
      expect(finals(ev).map((f) => f.text)).toEqual([`Tamam${mark}`]);
      expect(partials(ev).map((p) => p.text)).toEqual(['Devam']);
    }
  });

  it('6. punctuation inside a non-final tail does NOT split', () => {
    const ev = run([[nf('Hello', 0, 300), nf('.', 300, 320), nf(' Next', 400, 600)]]);
    expect(finals(ev)).toHaveLength(0);
    expect(partials(ev)[0]?.text).toBe('Hello. Next');
  });

  it('7. a dot after a digit or a known abbreviation does not split; closing quote after a mark does', () => {
    const decimal = run([[fin('Oran', 0, 200), fin(' 3', 200, 300), fin('.', 300, 310), fin('5', 310, 400), fin(' oldu', 450, 700)]]);
    expect(finals(decimal)).toHaveLength(0);
    const ordinal = run([[fin('Bu', 0, 200, 'tr'), fin(' 3', 200, 300, 'tr'), fin('.', 300, 310, 'tr'), fin(' madde', 350, 700, 'tr')]]);
    expect(finals(ordinal)).toHaveLength(0);
    const abbr = run([[fin('Call', 0, 200), fin(' Dr', 200, 300), fin('.', 300, 310), fin(' Smith', 350, 700)]]);
    expect(finals(abbr)).toHaveLength(0);
    const quote = run([[fin('He', 0, 100), fin(' said', 100, 200), fin(' "go', 200, 300), fin('."', 300, 350), fin(' Then', 400, 600)]]);
    expect(finals(quote).map((f) => f.text)).toEqual(['He said "go."']);
  });

  it('8. comma splits only after the segment exceeds 8 s', () => {
    const short = run([[fin('First', 0, 500), fin(',', 500, 520), fin(' second', 600, 900)]]);
    expect(finals(short)).toHaveLength(0);
    const long = run([
      [fin('Word', 0, 500), fin(' more', 500, 4000), fin(' words', 4000, 8500), fin(',', 8500, 8600), fin(' and', 8700, 9000)],
    ]);
    expect(finals(long).map((f) => f.text)).toEqual(['Word more words,']);
    expect(partials(long).map((p) => p.text)).toEqual(['and']);
  });

  it('9. hard cut at a word boundary beyond 15 s (never inside a word piece)', () => {
    const ev = run([
      [
        fin('a', 0, 1000), fin(' b', 1000, 8000), fin(' c', 8000, 14000),
        fin(' d', 14500, 15000),
        fin('e', 15000, 15500), // continuation piece without leading space: must stay with "d"
        fin(' f', 15900, 16500), // new word starting after 15 s -> cut before it
      ],
    ]);
    expect(finals(ev).map((f) => f.text)).toEqual(['a b c de']);
    expect(partials(ev).map((p) => p.text)).toEqual(['f']);
  });

  it('10. final is emitted before the next segment’s partial in the same message', () => {
    const ev = run([[fin('One.', 0, 500), nf(' Tw', 600, 700)]]);
    expect(ev.map((e) => e.type)).toEqual(['final', 'partial']);
  });

  it('11. a final clears the shown partial: no empty partial when nothing else is pending', () => {
    const ev = run([[nf('Hi there', 0, 500)], [fin('Hi', 0, 200), fin(' there', 200, 500), END]]);
    expect(ev.map((e) => e.type)).toEqual(['partial', 'final']);
  });

  it('12. an empty partial is emitted when a shown tail disappears without a final', () => {
    const ev = run([[nf('Umm', 0, 200)], []]);
    expect(partials(ev)).toEqual([
      { text: 'Umm', language: 'en', startMs: 0 },
      { text: '', language: null, startMs: 0 },
    ]);
  });

  it('13. consecutive <end> tokens and whitespace-only segments emit nothing', () => {
    const ev = run([[END, fin(' ', 0, 10), END]]);
    expect(ev).toEqual([]);
  });

  it('14. majority language wins for a TR sentence with an EN term and vice versa', () => {
    const tr = run([[fin('Yarın', 0, 300, 'tr'), fin(' deadline', 300, 700, 'en'), fin(' için', 700, 900, 'tr'), END]]);
    expect(finals(tr)[0]?.language).toBe('tr');
    const en = run([[fin('The', 0, 100, 'en'), fin(' toplantı', 100, 600, 'tr'), fin(' starts', 600, 900, 'en'), fin(' now', 900, 1100, 'en'), END]]);
    expect(finals(en)[0]?.language).toBe('en');
  });

  it('15. unsupported or missing language -> null; ties go to the language seen first', () => {
    expect(majorityLanguage([{ text: 'こんにちは', language: 'ja' }])).toBeNull();
    expect(majorityLanguage([{ text: 'abc' }])).toBeNull();
    expect(majorityLanguage([{ text: 'abc', language: 'tr' }, { text: 'xyz', language: 'en' }])).toBe('tr');
    expect(majorityLanguage([{ text: 'abc', language: 'en-US' }])).toBe('en');
    // punctuation carries no weight
    expect(majorityLanguage([{ text: 'ab', language: 'tr' }, { text: '.....', language: 'en' }])).toBe('tr');
  });

  it('16. confidence is the mean of reporting tokens (4 decimals), null when none report it', () => {
    expect(averageConfidence([{ text: 'a', confidence: 1 }, { text: 'b', confidence: 0.5 }, { text: 'c' }])).toBe(0.75);
    expect(averageConfidence([{ text: 'a' }])).toBeNull();
    const ev = run([[{ text: 'Merhaba', start_ms: 0, end_ms: 100, is_final: true, language: 'tr' }, END]]);
    expect(finals(ev)[0]?.confidence).toBeNull();
  });

  it('17. tokens without timing fall back to the last known end time', () => {
    const ev = run([
      [fin('Bir.', 100, 500)],
      [{ text: ' İki', is_final: true, language: 'tr' }, { text: '.', is_final: true, language: 'tr' }],
    ]);
    expect(finals(ev)[1]).toMatchObject({ text: 'İki.', startMs: 500, endMs: 500 });
  });

  it('18. translated tokens and non-final special tokens are ignored', () => {
    const ev = run([
      [
        fin('Hello', 0, 300),
        { text: 'Merhaba', is_final: true, translation_status: 'translation', language: 'tr' },
        { text: '<end>', is_final: false },
        END,
      ],
    ]);
    expect(finals(ev).map((f) => f.text)).toEqual(['Hello']);
  });

  it('19. final tokens spread over many messages accumulate until the boundary', () => {
    const a = new TokenAssembler();
    expect(a.push([fin('Yarın', 0, 300, 'tr')])).toEqual([{ type: 'partial', event: { text: 'Yarın', language: 'tr', startMs: 0 } }]);
    expect(a.push([fin(' toplantı', 300, 800, 'tr'), nf(' var', 800, 1000, 'tr')]).map((e) => e.type)).toEqual(['partial']);
    const last = a.push([fin(' var', 800, 1000, 'tr'), fin('.', 1000, 1010, 'tr')]);
    expect(finals(last)).toEqual([{ text: 'Yarın toplantı var.', language: 'tr', startMs: 0, endMs: 1010, confidence: 0.9 }]);
  });

  it('20. flush() promotes the leftover (incl. non-final tail) to a final; flush(false) drops the tail', () => {
    const a = new TokenAssembler();
    a.push([fin('Kapanış', 0, 400, 'tr'), nf(' sözü', 400, 700, 'tr')]);
    const ev = a.flush();
    expect(finals(ev)).toEqual([{ text: 'Kapanış sözü', language: 'tr', startMs: 0, endMs: 700, confidence: 0.9 }]);
    expect(partials(ev)).toEqual([]); // the shown partial is replaced by the final, nothing to clear

    const b = new TokenAssembler();
    b.push([fin('Kapanış', 0, 400, 'tr'), nf(' sözü', 400, 700, 'tr')]);
    const ev2 = b.flush(false);
    expect(finals(ev2).map((f) => f.text)).toEqual(['Kapanış']);
    expect(flushIsIdempotent(b)).toBe(true);
  });

  it('21. reset() forgets the open segment', () => {
    const a = new TokenAssembler();
    a.push([fin('Hello', 0, 300)]);
    a.reset();
    expect(a.flush()).toEqual([]);
  });

  it('22. custom thresholds are honoured', () => {
    const ev = run([[fin('a', 0, 500), fin(',', 500, 600), fin(' b', 700, 900)]], { commaSplitAfterMs: 100 });
    expect(finals(ev).map((f) => f.text)).toEqual(['a,']);
  });

  it('23. realistic TR conversation: three sentences across several messages keep order and segment times', () => {
    const ev = run([
      [nf('Merhaba', 0, 400, 'tr')],
      [fin('Merhaba', 0, 400, 'tr'), fin(' herkese', 400, 900, 'tr'), fin('.', 900, 910, 'tr'), nf(' Bugün', 1200, 1500, 'tr')],
      [fin(' Bugün', 1200, 1500, 'tr'), fin(' sprint', 1500, 2000, 'en'), fin(' planlaması', 2000, 2600, 'tr'), fin(' var', 2600, 2900, 'tr'), END],
      [fin('Okay', 4000, 4400, 'en'), fin('?', 4400, 4410, 'en'), nf(' Başlayalım', 4600, 5200, 'tr')],
    ]);
    expect(finals(ev)).toEqual([
      { text: 'Merhaba herkese.', language: 'tr', startMs: 0, endMs: 910, confidence: 0.9 },
      { text: 'Bugün sprint planlaması var', language: 'tr', startMs: 1200, endMs: 2900, confidence: 0.9 },
      { text: 'Okay?', language: 'en', startMs: 4000, endMs: 4410, confidence: 0.9 },
    ]);
    const types = ev.map((e) => e.type);
    // finals always precede the partial of the next segment
    expect(types.indexOf('final')).toBeLessThan(types.lastIndexOf('partial'));
    expect(partials(ev).at(-1)).toEqual({ text: 'Başlayalım', language: 'tr', startMs: 4600 });
  });
});

describe('joinText', () => {
  it('concatenates without adding spaces and trims', () => {
    expect(joinText([{ text: ' Hi' }, { text: ' there' }, { text: '.' }])).toBe('Hi there.');
  });
});

function flushIsIdempotent(a: TokenAssembler): boolean {
  return a.flush().length === 0;
}
