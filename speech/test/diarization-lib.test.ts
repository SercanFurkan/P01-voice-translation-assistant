import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  EXHAUSTIVE_MAX_LABELS,
  assignSpeakers,
  attributionAccuracy,
  buildOverlapMatrix,
  computeRunMetrics,
  dominantReference,
  estimateCost,
  formatPlan,
  formatRecordingReport,
  hypothesisSpeakerCount,
  labelFlipsPerMinute,
  mixedSegmentRate,
  parseAudacityLabels,
  parseEvalArgs,
  parseJsonReference,
  parseReference,
  planRuns,
  runAllOrAbort,
  rawFinalTokenSpans,
  verdictFor,
} from '../scripts/diarization-lib';
import type { FinalRecord, RefTurn, RunMetrics, Span } from '../scripts/diarization-lib';

const turn = (startS: number, endS: number, speaker: string): RefTurn => ({ startMs: startS * 1000, endMs: endS * 1000, speaker });
const span = (startS: number, endS: number, label?: string): Span => ({ startMs: startS * 1000, endMs: endS * 1000, label });

/** 0-10 s Ayşe, 10-20 s Mehmet, 20-30 s Ayşe. */
const TURNS = [turn(0, 10, 'Ayşe'), turn(10, 20, 'Mehmet'), turn(20, 30, 'Ayşe')];

describe('reference parsing', () => {
  it('parses an Audacity label export (tabs, comma decimals, blank and frequency lines, CRLF, BOM)', () => {
    const text = '\uFEFF0.000000\t5.250000\tAyşe\r\n\\\t100.0\t2000.0\r\n\r\n5,5\t8.0\tMehmet Bey\r\n';
    expect(parseReference(text)).toEqual([
      { startMs: 0, endMs: 5250, speaker: 'Ayşe' },
      { startMs: 5500, endMs: 8000, speaker: 'Mehmet Bey' },
    ]);
  });

  it('parses the JSON form and sorts by start time; overlapping turns are allowed', () => {
    const json = JSON.stringify({ turns: [{ start: 4, end: 9, speaker: 'B' }, { start: 0, end: 5.2, speaker: ' A ' }] });
    expect(parseReference(json)).toEqual([
      { startMs: 0, endMs: 5200, speaker: 'A' },
      { startMs: 4000, endMs: 9000, speaker: 'B' },
    ]);
    expect(parseJsonReference(json)).toHaveLength(2);
  });

  it('explains what is wrong with a line', () => {
    expect(() => parseAudacityLabels('0.0\t1.0')).toThrow(/line 1.*start<TAB>end<TAB>speaker/u);
    expect(() => parseAudacityLabels('0.0\t1.0\tA\nx\t2.0\tB')).toThrow(/line 2.*not a valid time/u);
    expect(() => parseAudacityLabels('3.0\t1.0\tA')).toThrow(/ends before it starts/u);
    expect(() => parseAudacityLabels('0\t1\t  ')).toThrow(/speaker name is empty/u);
    expect(() => parseJsonReference('{"turns":[{"start":"0","end":1,"speaker":"A"}]}')).toThrow(/turn 1/u);
    expect(() => parseJsonReference('{"nope":1}')).toThrow(/"turns" array/u);
    expect(() => parseJsonReference('{oops')).toThrow(/not valid JSON/u);
    expect(() => parseReference('')).toThrow(/no turns/u);
  });
});

describe('dominant reference and coverage', () => {
  it('picks the speaker with the most overlap and reports coverage', () => {
    expect(dominantReference(8000, 14000, TURNS)).toEqual({ speaker: 'Mehmet', coverage: 1 });
    expect(dominantReference(8000, 12000, TURNS).speaker).toBe('Ayşe'); // tie 2 s / 2 s: first (Ayşe) wins by insertion
    expect(dominantReference(28000, 40000, TURNS)).toMatchObject({ speaker: 'Ayşe', coverage: 2 / 12 });
    expect(dominantReference(40000, 50000, TURNS)).toEqual({ speaker: null, coverage: 0 });
    expect(dominantReference(5000, 5000, TURNS)).toEqual({ speaker: null, coverage: 0 });
  });

  it('overlapping reference turns of different speakers do not push coverage above 1', () => {
    const t = [turn(0, 10, 'A'), turn(5, 10, 'B')];
    expect(dominantReference(0, 10000, t)).toEqual({ speaker: 'A', coverage: 1 });
  });
});

describe('speaker assignment', () => {
  it('finds the optimal one-to-one mapping even where greedy-by-row would fail', () => {
    const spans = [span(0, 10, 'x'), span(10, 20, 'y'), span(20, 30, 'x')];
    const m = assignSpeakers(buildOverlapMatrix(spans, TURNS), ['Ayşe', 'Mehmet']);
    expect(Object.fromEntries(m.map)).toEqual({ x: 'Ayşe', y: 'Mehmet' });
    expect(m.method).toBe('exhaustive');
    expect(m.overlapMs.get('x')).toBe(20_000);
  });

  it('is globally optimal: label 1 is better used for B when A is claimed more by label 2', () => {
    // 1: A 6 s, B 5 s; 2: A 10 s, B 0. Greedy on row 1 would take A; the optimum is 1->B, 2->A (15 > 6).
    const matrix = new Map([
      ['1', new Map([['A', 6000], ['B', 5000]])],
      ['2', new Map([['A', 10_000]])],
    ]);
    expect(Object.fromEntries(assignSpeakers(matrix, ['A', 'B']).map)).toEqual({ '1': 'B', '2': 'A' });
  });

  it('leaves surplus hypothesis speakers unmapped (and a label with no overlap too)', () => {
    const spans = [span(0, 10, '1'), span(10, 20, '2'), span(20, 25, '3'), span(25, 30, '9')];
    const turns = [turn(0, 10, 'A'), turn(10, 20, 'B'), turn(20, 30, 'A')];
    const m = assignSpeakers(buildOverlapMatrix(spans, turns), ['A', 'B']);
    expect([...m.map.keys()].sort()).toHaveLength(2);
    expect(m.map.get('2')).toBe('B');
    expect(m.map.get('1')).toBe('A');
    expect(m.map.has('3')).toBe(false);
  });

  it('falls back to greedy above 8 labels', () => {
    const labels = Array.from({ length: EXHAUSTIVE_MAX_LABELS + 1 }, (_, i) => `h${i}`);
    const matrix = new Map(labels.map((l, i) => [l, new Map([[`r${i}`, 1000 * (i + 1)]])]));
    const m = assignSpeakers(matrix, labels.map((_, i) => `r${i}`));
    expect(m.method).toBe('greedy');
    expect(m.map.size).toBe(labels.length);
    expect(m.map.get('h3')).toBe('r3');
  });
});

describe('attribution accuracy', () => {
  const mapping = new Map([['1', 'Ayşe'], ['2', 'Mehmet']]);

  it('is duration-weighted (primary) and per segment', () => {
    const finals = [span(0, 8, '1'), span(10, 12, '1'), span(12, 20, '2')]; // second one wrong, 2 s
    const r = attributionAccuracy(finals, TURNS, mapping);
    expect(r).toMatchObject({ evaluated: 3, unlabelled: 0, correctCount: 2 });
    expect(r.accuracyTime).toBeCloseTo(16 / 18, 6);
    expect(r.accuracySegments).toBeCloseTo(2 / 3, 6);
  });

  it('excludes segments with less than 50% reference coverage', () => {
    const finals = [span(0, 10, '1'), span(28, 40, '2')]; // 2 s of 12 s covered
    const r = attributionAccuracy(finals, TURNS, mapping);
    expect(r).toMatchObject({ evaluated: 1, unlabelled: 1, correctCount: 1 });
    expect(r.accuracyTime).toBe(1);
  });

  it('counts unlabelled hypothesis and unmapped labels as wrong; NaN when nothing is evaluated', () => {
    const r = attributionAccuracy([span(0, 10, undefined), span(10, 20, '7')], TURNS, mapping);
    expect(r).toMatchObject({ evaluated: 2, correctCount: 0, accuracyTime: 0 });
    expect(attributionAccuracy([], TURNS, mapping).accuracyTime).toBeNaN();
    expect(attributionAccuracy([span(40, 50, '1')], TURNS, mapping).accuracySegments).toBeNaN();
  });
});

describe('mixed segments, speaker count, flips', () => {
  it('a final is mixed when two reference speakers each have >= 500 ms inside it', () => {
    const finals = [span(0, 9.9, '1'), span(9.4, 10.6, '1'), span(9.6, 10.4, '1'), span(9.7, 10.2, '1')];
    // 2nd: 0.6 s + 0.6 s -> mixed; 3rd: 0.4 + 0.4 -> not; 4th: 0.3 + 0.2 -> not; 1st single speaker
    expect(mixedSegmentRate(finals, TURNS)).toBe(1 / 4);
    expect(mixedSegmentRate([], TURNS)).toBeNaN();
  });

  it('counts distinct hypothesis labels', () => {
    expect(hypothesisSpeakerCount([span(0, 1, '1'), span(1, 2, '2'), span(2, 3, '1'), span(3, 4)])).toBe(2);
  });

  it('counts label flips of the same open segment per audio minute', () => {
    const partials = [
      { startMs: 0, label: '1' }, { startMs: 0, label: '2' }, { startMs: 0, label: '1' }, // 2 flips
      { startMs: 3000, label: '2' }, { startMs: 3000, label: '2' }, // none
      { startMs: 6000, label: '1' }, // a new segment is not a flip
      { startMs: 6000, label: undefined }, { startMs: 6000, label: '2' }, // unknown labels never count
    ];
    expect(labelFlipsPerMinute(partials, 120_000)).toBe(1);
    expect(labelFlipsPerMinute(partials, 0)).toBe(0);
  });

  it('keeps final labelled raw tokens only', () => {
    const spans = rawFinalTokenSpans([
      {
        tokens: [
          { text: 'Hi', start_ms: 0, end_ms: 300, is_final: true, speaker: '1' },
          { text: ' x', start_ms: 300, end_ms: 400, is_final: false, speaker: '1' },
          { text: '<end>', is_final: true },
          { text: '.', start_ms: 400, end_ms: 410, is_final: true },
          { text: ' y', is_final: true, speaker: '2' },
        ],
      },
      {},
    ]);
    expect(spans).toEqual([{ startMs: 0, endMs: 300, label: '1' }]);
  });
});

function finalRecord(startS: number, endS: number, label: string | undefined, lagMs: number, pipeMs?: number): FinalRecord {
  return {
    text: 't', startMs: startS * 1000, endMs: endS * 1000, label,
    arrivedMs: endS * 1000 + lagMs,
    ...(pipeMs !== undefined ? { translatedMs: endS * 1000 + pipeMs } : {}),
  };
}

describe('computeRunMetrics', () => {
  const finals = [finalRecord(0, 8, '1', 800, 1500), finalRecord(10, 18, '2', 1000, 1800), finalRecord(20, 28, '1', 1200, 2400)];
  const partials = [{ startMs: 0, label: '1' }, { startMs: 0, label: '2' }, { startMs: 10_000, label: '2' }];
  const tokens = [span(0, 8, '1'), span(10, 18, '2'), span(20, 28, '2')]; // last token run is wrong

  it('diarization on: accuracy, mapping, mixed, speakers, flips, latency percentiles', () => {
    const m = computeRunMetrics({ diarization: true, finals, partials, rawTokenSpans: tokens, turns: TURNS, audioMs: 30_000 });
    expect(m).toMatchObject({ finals: 3, accuracyTime: 1, accuracySegments: 1, unlabelled: 0, hypSpeakers: 2, refSpeakers: 2, mixedRate: 0, streams: 1 });
    expect(m.flipsPerMinute).toBe(2); // 1 flip in 30 s
    expect(m.tokenAccuracy).toBeCloseTo(16 / 24, 6);
    expect(m.mapping).toEqual([
      { label: '1', speaker: 'Ayşe', seconds: 16 },
      { label: '2', speaker: 'Mehmet', seconds: 8 },
    ].sort((a, b) => a.label.localeCompare(b.label)));
    expect(m.sttFinalMs).toEqual({ p50: 1000, p95: 1200 });
    expect(m.pipelineMs).toEqual({ p50: 1800, p95: 2400 });
  });

  it('diarization off: latency only, no speaker metrics', () => {
    const m = computeRunMetrics({ diarization: false, finals: finals.map((f) => ({ ...f, label: undefined, translatedMs: undefined })), partials, rawTokenSpans: [], turns: TURNS, audioMs: 30_000 });
    expect(m).toMatchObject({ accuracyTime: null, mixedRate: null, hypSpeakers: null, flipsPerMinute: null, mapping: [], pipelineMs: null });
    expect(m.sttFinalMs.p95).toBe(1200);
  });
});

describe('plan, cost, arguments', () => {
  it('plans the baseline plus one on-run per delay', () => {
    expect(planRuns([1000, 2000]).map((r) => [r.name, r.diarization, r.maxEndpointDelayMs])).toEqual([
      ['off@1000', false, 1000],
      ['on@1000', true, 1000],
      ['on@2000', true, 2000],
    ]);
    expect(planRuns([1500]).map((r) => r.name)).toEqual(['off@1000', 'on@1500']);
  });

  it('estimates the documented costs: 5 min x 3 runs about $0.03, +$0.01 with --translate; three 5-min recordings about $0.09', () => {
    const one = estimateCost([5], 3, false, false);
    expect(one.audioMinutes).toBe(15);
    expect(one.sttUsd).toBeCloseTo(0.03, 6);
    expect(one.wallMinutes).toBe(15);
    const tr = estimateCost([5], 3, true, false);
    expect(tr.translateUsd).toBeGreaterThan(0.009);
    expect(tr.translateUsd).toBeLessThan(0.012);
    expect(estimateCost([5], 3, false, true).wallMinutes).toBe(5);
    expect(estimateCost([5, 5, 5], 3, false, false).sttUsd).toBeCloseTo(0.09, 6);
    expect(estimateCost([3], 3, false, false).totalUsd).toBeCloseTo(0.018, 6);
  });

  it('parses the documented command line', () => {
    const r = parseEvalArgs(['--audio', 'a.wav', '--ref', 'a.txt', '--audio', 'b.wav', '--ref', 'b.json', '--hints', 'de, en', '--delays', '1000,1000,3000', '--translate', '--parallel', '--verbose', '--dump-tokens', 'tok.json', '--out', 'r.json', '--yes']);
    expect(r).toEqual({
      args: { audio: ['a.wav', 'b.wav'], ref: ['a.txt', 'b.json'], hints: ['de', 'en'], delays: [1000, 3000], translate: true, parallel: true, verbose: true, dumpTokens: 'tok.json', out: 'r.json', yes: true },
    });
    expect(parseEvalArgs(['--audio', 'a.wav', '--ref', 'a.txt'])).toMatchObject({ args: { delays: [1000, 2000], hints: ['tr', 'en'], yes: false } });
  });

  it('rejects bad command lines with a readable message', () => {
    expect(parseEvalArgs([])).toMatchObject({ error: expect.stringContaining('--audio') });
    expect(parseEvalArgs(['--audio', 'a.wav'])).toMatchObject({ error: expect.stringContaining('same number') });
    expect(parseEvalArgs(['--audio', 'a.wav', '--ref'])).toMatchObject({ error: '--ref needs a value' });
    expect(parseEvalArgs(['--audio', 'a.wav', '--ref', '--yes'])).toMatchObject({ error: '--ref needs a value' });
    expect(parseEvalArgs(['--audio', 'a', '--ref', 'b', '--delays', '100'])).toMatchObject({ error: expect.stringContaining('--delays') });
    expect(parseEvalArgs(['--audio', 'a', '--ref', 'b', '--delays', 'x'])).toMatchObject({ error: expect.stringContaining('--delays') });
    expect(parseEvalArgs(['--bogus'])).toMatchObject({ error: 'unknown argument "--bogus"' });
  });
});

describe('verdict and report', () => {
  const base = (over: Partial<RunMetrics>): RunMetrics => ({
    finals: 10, accuracyTime: 0.9, accuracySegments: 0.9, unlabelled: 0, tokenAccuracy: 0.9, mixedRate: 0.05, hypSpeakers: 3, refSpeakers: 3,
    flipsPerMinute: 2, sttFinalMs: { p50: 800, p95: 1100 }, pipelineMs: null, mapping: [], mappingMethod: 'exhaustive', streams: 1, ...over,
  });
  const off = base({ accuracyTime: null, hypSpeakers: null, sttFinalMs: { p50: 700, p95: 1000 } });

  it('passes when every part of the pre-registered rule holds', () => {
    expect(verdictFor(base({}), off, false)).toEqual({ passes: true, reasons: [] });
    expect(verdictFor(base({ pipelineMs: { p50: 1500, p95: 2900 }, sttFinalMs: { p50: 800, p95: 1250 } }), off, true).passes).toBe(true);
  });

  it('fails on each criterion with its own reason', () => {
    expect(verdictFor(base({ accuracyTime: 0.84 }), off, false).reasons[0]).toMatch(/accuracy 84.0%/u);
    expect(verdictFor(base({ hypSpeakers: 5 }), off, false).reasons[0]).toMatch(/speaker count 5 vs reference 3/u);
    expect(verdictFor(base({ sttFinalMs: { p50: 900, p95: 1400 } }), null, false).reasons[0]).toMatch(/sttFinal p95 1400/u);
    expect(verdictFor(base({ pipelineMs: { p50: 1, p95: 3100 } }), off, true).reasons[0]).toMatch(/pipeline p95 3100/u);
    expect(verdictFor(base({ sttFinalMs: { p50: 800, p95: 1301 } }), base({ sttFinalMs: { p50: 700, p95: 900 } }), false).reasons.join()).toMatch(/worse than off@1000/u);
    expect(verdictFor(base({ accuracyTime: Number.NaN }), off, false).reasons[0]).toMatch(/no attribution accuracy/u);
  });

  it('prints the table and the mapping lines', () => {
    const lines = formatRecordingReport('a.wav', 252_000, TURNS, [
      { name: 'off@1000', metrics: off },
      { name: 'on@1000', metrics: base({ mapping: [{ label: '1', speaker: 'Ayşe', seconds: 97.1 }], pipelineMs: { p50: 1700, p95: 2450 } }) },
    ]);
    expect(lines[0]).toBe('recording a.wav  4:12  ref speakers 2  ref turns 3');
    expect(lines[1]).toContain('acc(time)');
    expect(lines[2]).toMatch(/^off@1000/u);
    expect(lines[3]).toMatch(/^on@1000\s+10\s+90\.0%\s+90\.0%\s+5\.0%\s+3\s+2\.0\s+800\/1100\s+1700\/2450/u);
    expect(lines[4]).toBe('mapping on@1000: "1"->Ayşe 97.1s  (raw token accuracy 90.0%)');
  });

  it('prints the plan with cost and time', () => {
    const cost = estimateCost([5], 3, false, false);
    const lines = formatPlan([{ name: 'a.wav', minutes: 5, refSpeakers: 3, turns: 58 }], planRuns([1000, 2000]), cost, { translate: false, parallel: false });
    expect(lines.join('\n')).toContain('runs per recording: off@1000, on@1000, on@2000 (sequential, real time)');
    expect(lines.join('\n')).toContain('estimated cost: $0.030');
    expect(lines.join('\n')).toContain('wall time about 15 min');
  });
});

/* ---- The script itself: without --yes it must not touch the network or read keys ---- */
describe('diarization-eval.ts without --yes', () => {
  const dir = mkdtempSync(join(tmpdir(), 'diar-eval-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function wav(seconds: number): Buffer {
    const pcm = Buffer.alloc(seconds * 32_000);
    const out = Buffer.alloc(44 + pcm.length);
    out.write('RIFF', 0); out.writeUInt32LE(36 + pcm.length, 4); out.write('WAVE', 8); out.write('fmt ', 12);
    out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22); out.writeUInt32LE(16_000, 24);
    out.writeUInt32LE(32_000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36);
    out.writeUInt32LE(pcm.length, 40); pcm.copy(out, 44);
    return out;
  }

  const script = fileURLToPath(new URL('../scripts/diarization-eval.ts', import.meta.url));
  const guard = join(dir, 'no-network.cjs');
  writeFileSync(
    guard,
    [
      "const net = require('node:net');",
      "const orig = net.Socket.prototype.connect;",
      "net.Socket.prototype.connect = function (...a) {",
      "  const o = Array.isArray(a[0]) ? a[0][0] : a[0]; const local = typeof o === 'string' || (o && typeof o === 'object' && typeof o.path === 'string');",
      "  if (local) return orig.apply(this, a); // local pipes (the TypeScript loader) are fine",
      "  console.error('NETWORK-ATTEMPT'); process.exit(97);",
      "};",
      "globalThis.fetch = () => { console.error('NETWORK-ATTEMPT'); process.exit(97); };",
    ].join('\n'),
  );
  writeFileSync(join(dir, 'a.wav'), wav(3));
  writeFileSync(join(dir, 'a.txt'), '0.0\t1.5\tAyşe\n1.5\t3.0\tMehmet\n');

  function run(args: string[]) {
    return spawnSync(process.execPath, ['--require', guard, '--import', 'tsx', script, ...args], {
      encoding: 'utf8',
      cwd: fileURLToPath(new URL('..', import.meta.url)), // the speech workspace, so that tsx resolves
      env: { PATH: process.env.PATH ?? '', SONIOX_API_KEY: 'sk-test-must-not-be-used', ANTHROPIC_API_KEY: 'sk-test-must-not-be-used-either' },
      timeout: 60_000,
    });
  }

  it('the guard itself blocks a TCP connect (so the other tests prove something)', () => {
    const r = spawnSync(process.execPath, ['--require', guard, '-e', "require('node:net').connect(9, '127.0.0.1')"], { encoding: 'utf8', timeout: 20_000 });
    expect(r.status).toBe(97);
    expect(r.stderr).toContain('NETWORK-ATTEMPT');
  });

  it('prints the plan and the cost, exits 0, makes no network call and never echoes a key', () => {
    const r = run(['--audio', join(dir, 'a.wav'), '--ref', join(dir, 'a.txt'), '--translate']);
    const out = `${r.stdout}${r.stderr}`;
    expect(r.status, out).toBe(0);
    expect(out).toContain('Diarization eval plan');
    expect(out).toContain('off@1000, on@1000, on@2000');
    expect(out).toContain('estimated cost: $');
    expect(out).toContain('Nothing was sent');
    expect(out).not.toContain('NETWORK-ATTEMPT');
    expect(out).not.toContain('sk-test');
  });

  it('reports a bad command line or file with exit code 2 and no network', () => {
    const noRef = run(['--audio', join(dir, 'a.wav')]);
    expect(noRef.status).toBe(2);
    expect(noRef.stderr).toContain('same number');
    const badWav = run(['--audio', join(dir, 'a.txt'), '--ref', join(dir, 'a.txt')]);
    expect(badWav.status).toBe(2);
    expect(`${badWav.stdout}${badWav.stderr}`).not.toContain('NETWORK-ATTEMPT');
  });
});

describe('runAllOrAbort (parallel runs stop together)', () => {
  const tick = () => new Promise((r) => setTimeout(r, 5));

  it('aborts the other runs as soon as one fails, waits for them, then throws the first error', async () => {
    const framesSent = { b: 0, c: 0 };
    let bStopped = false;
    const streaming = (key: 'b' | 'c') => async (signal: AbortSignal): Promise<string> => {
      for (let i = 0; i < 1000; i++) {
        if (signal.aborted) {
          if (key === 'b') bStopped = true;
          throw new Error('aborted: another run failed');
        }
        framesSent[key]++;
        await tick();
      }
      return key;
    };
    const failing = async (): Promise<string> => {
      await tick();
      await tick();
      throw new Error('open failed');
    };
    await expect(runAllOrAbort([failing, streaming('b'), streaming('c')])).rejects.toThrow('open failed');
    expect(bStopped).toBe(true);
    const after = { ...framesSent };
    await new Promise((r) => setTimeout(r, 30));
    expect(framesSent).toEqual(after); // nothing keeps streaming once it returned
    expect(after.b).toBeLessThan(50);
  });

  it('returns all results in order when nothing fails, and never aborts', async () => {
    const signals: boolean[] = [];
    const task = (v: number) => async (signal: AbortSignal) => {
      await tick();
      signals.push(signal.aborted);
      return v;
    };
    expect(await runAllOrAbort([task(1), task(2), task(3)])).toEqual([1, 2, 3]);
    expect(signals).toEqual([false, false, false]);
  });
});
