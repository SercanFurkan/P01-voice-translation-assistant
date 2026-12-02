/**
 * Pure helpers of the real diarization eval (`diarization-eval.ts`, ARCHITECTURE §15.6): reference parsing,
 * speaker assignment, accuracy / mixed / flip / latency metrics, cost estimate, argument parsing, verdict and report.
 * No I/O, no network: unit-tested offline (test/diarization-lib.test.ts).
 */
import { percentile } from './lib';

/* ------------------------------------------------------------------ */
/* Types                                                               */
/* ------------------------------------------------------------------ */

export interface RefTurn {
  startMs: number;
  endMs: number;
  speaker: string;
}

/** Anything with a time span and an (optional) speaker label: a final segment or a raw token. */
export interface Span {
  startMs: number;
  endMs: number;
  /** Raw hypothesis label (Soniox, stream-scoped); undefined = none. */
  label?: string | undefined;
}

export interface FinalRecord extends Span {
  text: string;
  /** Wall ms (relative to the first audio frame) when the final arrived. */
  arrivedMs: number;
  /** Wall ms when its translation was done (only with --translate). */
  translatedMs?: number | undefined;
}

export interface PartialRecord {
  startMs: number;
  label?: string | undefined;
}

/* ------------------------------------------------------------------ */
/* Reference parsing                                                   */
/* ------------------------------------------------------------------ */

const toMs = (seconds: number): number => Math.round(seconds * 1000);

function parseSeconds(raw: string, where: string): number {
  const n = Number(raw.trim().replace(',', '.'));
  if (!Number.isFinite(n) || n < 0) throw new Error(`${where}: "${raw.trim()}" is not a valid time in seconds`);
  return n;
}

function checkTurn(turn: RefTurn, where: string): RefTurn {
  if (turn.speaker.length === 0) throw new Error(`${where}: the speaker name is empty`);
  if (turn.endMs < turn.startMs) throw new Error(`${where}: the turn ends before it starts`);
  return turn;
}

/**
 * Audacity label export: one label per line, `start<TAB>end<TAB>speaker` (seconds). Blank lines and the
 * `\` frequency-range lines Audacity may add are skipped. Overlapping turns are allowed.
 */
export function parseAudacityLabels(text: string): RefTurn[] {
  const turns: RefTurn[] = [];
  text.split(/\r?\n/u).forEach((line, i) => {
    const where = `labels line ${i + 1}`;
    if (line.trim().length === 0 || line.startsWith('\\')) return;
    const cols = line.split('\t');
    if (cols.length < 3) throw new Error(`${where}: expected "start<TAB>end<TAB>speaker"`);
    turns.push(
      checkTurn(
        {
          startMs: toMs(parseSeconds(cols[0] as string, where)),
          endMs: toMs(parseSeconds(cols[1] as string, where)),
          speaker: cols.slice(2).join(' ').trim(),
        },
        where,
      ),
    );
  });
  return turns;
}

/** JSON reference: `{"turns":[{"start":0.0,"end":5.2,"speaker":"Ayşe"}]}` (seconds). */
export function parseJsonReference(text: string): RefTurn[] {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new Error('reference JSON is not valid JSON');
  }
  const list = (data as { turns?: unknown } | null)?.turns;
  if (!Array.isArray(list)) throw new Error('reference JSON needs a "turns" array');
  return list.map((raw, i) => {
    const where = `reference turn ${i + 1}`;
    const t = raw as { start?: unknown; end?: unknown; speaker?: unknown };
    if (typeof t?.start !== 'number' || typeof t.end !== 'number' || typeof t.speaker !== 'string') {
      throw new Error(`${where}: needs numeric "start" and "end" (seconds) and a string "speaker"`);
    }
    if (!Number.isFinite(t.start) || !Number.isFinite(t.end) || t.start < 0) throw new Error(`${where}: invalid time`);
    return checkTurn({ startMs: toMs(t.start), endMs: toMs(t.end), speaker: t.speaker.trim() }, where);
  });
}

/** Either format: JSON if the text starts with `{`, Audacity labels otherwise. Sorted by start time. */
export function parseReference(text: string): RefTurn[] {
  const clean = text.replace(/^\uFEFF/u, '');
  const turns = clean.trimStart().startsWith('{') ? parseJsonReference(clean) : parseAudacityLabels(clean);
  if (turns.length === 0) throw new Error('the reference has no turns');
  return turns.sort((a, b) => a.startMs - b.startMs || a.endMs - b.endMs);
}

export function referenceSpeakers(turns: readonly RefTurn[]): string[] {
  return [...new Set(turns.map((t) => t.speaker))];
}

/* ------------------------------------------------------------------ */
/* Overlap, mapping, accuracy                                          */
/* ------------------------------------------------------------------ */

export function overlapMs(aStart: number, aEnd: number, bStart: number, bEnd: number): number {
  return Math.max(0, Math.min(aEnd, bEnd) - Math.max(aStart, bStart));
}

/** Total length of the union of intervals. */
function unionLength(intervals: Array<[number, number]>): number {
  const sorted = [...intervals].sort((a, b) => a[0] - b[0]);
  let total = 0;
  let curStart = 0;
  let curEnd = -1;
  for (const [s, e] of sorted) {
    if (s > curEnd) {
      if (curEnd > curStart) total += curEnd - curStart;
      curStart = s;
      curEnd = e;
    } else if (e > curEnd) {
      curEnd = e;
    }
  }
  if (curEnd > curStart) total += curEnd - curStart;
  return total;
}

/** Per reference speaker: how much of [startMs, endMs] their turns cover (union per speaker, overlaps merged). */
export function referenceOverlaps(startMs: number, endMs: number, turns: readonly RefTurn[]): Map<string, number> {
  const bySpeaker = new Map<string, Array<[number, number]>>();
  for (const t of turns) {
    const s = Math.max(startMs, t.startMs);
    const e = Math.min(endMs, t.endMs);
    if (e <= s) continue;
    const list = bySpeaker.get(t.speaker) ?? [];
    list.push([s, e]);
    bySpeaker.set(t.speaker, list);
  }
  return new Map([...bySpeaker].map(([speaker, list]) => [speaker, unionLength(list)]));
}

export interface DominantReference {
  /** Reference speaker with the most overlap, or null if nothing overlaps. */
  speaker: string | null;
  /** Fraction (0..1) of the span covered by any reference turn. */
  coverage: number;
}

/** Reference speaker of a span (most overlap) and how much of the span the reference covers at all. */
export function dominantReference(startMs: number, endMs: number, turns: readonly RefTurn[]): DominantReference {
  const duration = endMs - startMs;
  if (duration <= 0) return { speaker: null, coverage: 0 };
  const overlaps = referenceOverlaps(startMs, endMs, turns);
  let speaker: string | null = null;
  let best = 0;
  for (const [s, ms] of overlaps) {
    if (ms > best) {
      best = ms;
      speaker = s;
    }
  }
  const covered = unionLength(
    turns
      .map((t): [number, number] => [Math.max(startMs, t.startMs), Math.min(endMs, t.endMs)])
      .filter(([s, e]) => e > s),
  );
  return { speaker, coverage: Math.min(1, covered / duration) };
}

/** hypothesis label -> reference speaker -> overlapped ms (spans without a label are skipped). */
export type OverlapMatrix = Map<string, Map<string, number>>;

export function buildOverlapMatrix(spans: readonly Span[], turns: readonly RefTurn[]): OverlapMatrix {
  const matrix: OverlapMatrix = new Map();
  for (const span of spans) {
    if (span.label === undefined) continue;
    const row = matrix.get(span.label) ?? new Map<string, number>();
    matrix.set(span.label, row);
    for (const [speaker, ms] of referenceOverlaps(span.startMs, span.endMs, turns)) {
      row.set(speaker, (row.get(speaker) ?? 0) + ms);
    }
  }
  return matrix;
}

export interface SpeakerMapping {
  /** hypothesis label -> reference speaker. Hypothesis labels missing here are unmapped (always wrong). */
  map: Map<string, string>;
  /** Overlapped ms of each mapped pair. */
  overlapMs: Map<string, number>;
  method: 'exhaustive' | 'greedy';
}

export const EXHAUSTIVE_MAX_LABELS = 8;

/**
 * Optimal one-to-one assignment hypothesis label -> reference speaker maximizing the total overlap. Exhaustive when
 * both sides have at most 8 labels, greedy (largest overlap first) above. Unmapped hypothesis speakers are allowed.
 */
export function assignSpeakers(matrix: OverlapMatrix, refSpeakers: readonly string[]): SpeakerMapping {
  const hyps = [...matrix.keys()].sort();
  const refs = [...refSpeakers].sort();
  const cell = (h: string, r: string): number => matrix.get(h)?.get(r) ?? 0;
  const map = new Map<string, string>();

  if (hyps.length <= EXHAUSTIVE_MAX_LABELS && refs.length <= EXHAUSTIVE_MAX_LABELS) {
    let bestScore = -1;
    let best: Array<string | null> = [];
    const chosen: Array<string | null> = [];
    const used = new Set<string>();
    const search = (i: number, score: number): void => {
      if (i === hyps.length) {
        if (score > bestScore) {
          bestScore = score;
          best = [...chosen];
        }
        return;
      }
      for (const r of refs) {
        if (used.has(r)) continue;
        used.add(r);
        chosen[i] = r;
        search(i + 1, score + cell(hyps[i] as string, r));
        used.delete(r);
      }
      chosen[i] = null; // leave this hypothesis label unmapped
      search(i + 1, score);
    };
    search(0, 0);
    best.forEach((r, i) => {
      if (r !== null && cell(hyps[i] as string, r) > 0) map.set(hyps[i] as string, r);
    });
    return finishMapping(map, cell, 'exhaustive');
  }

  const pairs = hyps
    .flatMap((h) => refs.map((r) => ({ h, r, ms: cell(h, r) })))
    .filter((p) => p.ms > 0)
    .sort((a, b) => b.ms - a.ms || a.h.localeCompare(b.h) || a.r.localeCompare(b.r));
  const usedRefs = new Set<string>();
  for (const p of pairs) {
    if (map.has(p.h) || usedRefs.has(p.r)) continue;
    map.set(p.h, p.r);
    usedRefs.add(p.r);
  }
  return finishMapping(map, cell, 'greedy');
}

function finishMapping(
  map: Map<string, string>,
  cell: (h: string, r: string) => number,
  method: SpeakerMapping['method'],
): SpeakerMapping {
  return { map, overlapMs: new Map([...map].map(([h, r]) => [h, cell(h, r)])), method };
}

export interface AccuracyResult {
  /** Spans judged (labelled reference coverage >= 50%). */
  evaluated: number;
  /** Spans excluded because the reference covers less than half of them. */
  unlabelled: number;
  correctCount: number;
  /** Duration-weighted share of correct spans (0..1); NaN if nothing was evaluated. */
  accuracyTime: number;
  /** Share of correct spans, each counting once; NaN if nothing was evaluated. */
  accuracySegments: number;
}

export const MIN_REFERENCE_COVERAGE = 0.5;

/**
 * Attribution accuracy: per span, the reference speaker = most-overlapping turn; correct if the mapped hypothesis
 * label equals it. A span with no label, or whose label is unmapped, is wrong. Spans with < 50% reference coverage
 * are "unlabelled" and excluded.
 */
export function attributionAccuracy(
  spans: readonly Span[],
  turns: readonly RefTurn[],
  mapping: ReadonlyMap<string, string>,
): AccuracyResult {
  let evaluated = 0;
  let unlabelled = 0;
  let correctCount = 0;
  let totalMs = 0;
  let correctMs = 0;
  for (const span of spans) {
    const ref = dominantReference(span.startMs, span.endMs, turns);
    if (ref.speaker === null || ref.coverage < MIN_REFERENCE_COVERAGE) {
      unlabelled++;
      continue;
    }
    const duration = span.endMs - span.startMs;
    const ok = span.label !== undefined && mapping.get(span.label) === ref.speaker;
    evaluated++;
    totalMs += duration;
    if (ok) {
      correctCount++;
      correctMs += duration;
    }
  }
  return {
    evaluated,
    unlabelled,
    correctCount,
    accuracyTime: evaluated === 0 ? Number.NaN : correctMs / totalMs,
    accuracySegments: evaluated === 0 ? Number.NaN : correctCount / evaluated,
  };
}

/** Share of finals that contain >= `minMs` of two or more reference speakers ("mixed" segments). NaN if no finals. */
export function mixedSegmentRate(spans: readonly Span[], turns: readonly RefTurn[], minMs = 500): number {
  let judged = 0;
  let mixed = 0;
  for (const span of spans) {
    if (span.endMs <= span.startMs) continue;
    judged++;
    const long = [...referenceOverlaps(span.startMs, span.endMs, turns).values()].filter((ms) => ms >= minMs);
    if (long.length >= 2) mixed++;
  }
  return judged === 0 ? Number.NaN : mixed / judged;
}

/** Distinct hypothesis labels among the spans. */
export function hypothesisSpeakerCount(spans: readonly Span[]): number {
  return new Set(spans.map((s) => s.label).filter((l): l is string => l !== undefined)).size;
}

/**
 * Label flips per audio minute: consecutive partials of the same open segment (same `startMs`) whose labels differ.
 * A flip means the open segment's speaker changed before it settled.
 */
export function labelFlipsPerMinute(partials: readonly PartialRecord[], audioMs: number): number {
  let flips = 0;
  let prev: PartialRecord | undefined;
  for (const p of partials) {
    if (prev && prev.startMs === p.startMs && prev.label !== undefined && p.label !== undefined && prev.label !== p.label) flips++;
    prev = p;
  }
  return audioMs <= 0 ? 0 : flips / (audioMs / 60_000);
}

/* ------------------------------------------------------------------ */
/* Raw tokens (via onRawResponse)                                      */
/* ------------------------------------------------------------------ */

export interface RawTokenLike {
  text?: string;
  start_ms?: number;
  end_ms?: number;
  is_final?: boolean;
  speaker?: string;
}

/** Final raw tokens that have a time span and a speaker label (special tokens and punctuation-only gaps excluded). */
export function rawFinalTokenSpans(responses: ReadonlyArray<{ tokens?: readonly RawTokenLike[] }>): Span[] {
  const spans: Span[] = [];
  for (const r of responses) {
    for (const t of r.tokens ?? []) {
      if (t.is_final !== true || typeof t.start_ms !== 'number' || typeof t.end_ms !== 'number') continue;
      if (t.text === '<end>' || t.text === '<fin>') continue;
      if (typeof t.speaker !== 'string' || t.speaker.length === 0) continue;
      spans.push({ startMs: t.start_ms, endMs: t.end_ms, label: t.speaker });
    }
  }
  return spans;
}

/* ------------------------------------------------------------------ */
/* One run                                                             */
/* ------------------------------------------------------------------ */

export interface RunInput {
  diarization: boolean;
  finals: readonly FinalRecord[];
  partials: readonly PartialRecord[];
  rawTokenSpans: readonly Span[];
  turns: readonly RefTurn[];
  audioMs: number;
  /** Number of streams that were opened (reconnects add to it). */
  streams?: number;
}

export interface LatencyPair {
  p50: number;
  p95: number;
}

export interface RunMetrics {
  finals: number;
  /** Attribution accuracy of finals (null when diarization was off). */
  accuracyTime: number | null;
  accuracySegments: number | null;
  unlabelled: number;
  tokenAccuracy: number | null;
  mixedRate: number | null;
  hypSpeakers: number | null;
  refSpeakers: number;
  flipsPerMinute: number | null;
  sttFinalMs: LatencyPair;
  pipelineMs: LatencyPair | null;
  mapping: Array<{ label: string; speaker: string; seconds: number }>;
  mappingMethod: SpeakerMapping['method'] | null;
  streams: number;
}

const pair = (values: readonly number[]): LatencyPair => ({ p50: percentile(values, 50), p95: percentile(values, 95) });

/** `sttFinalMs` = arrival of the final minus the end of its audio; `pipelineMs` = translation done minus the same. */
export function computeRunMetrics(input: RunInput): RunMetrics {
  const refSpeakers = referenceSpeakers(input.turns);
  const sttFinal = input.finals.map((f) => f.arrivedMs - f.endMs);
  const piped = input.finals.filter((f) => f.translatedMs !== undefined).map((f) => (f.translatedMs as number) - f.endMs);
  const base = {
    finals: input.finals.length,
    refSpeakers: refSpeakers.length,
    sttFinalMs: pair(sttFinal),
    pipelineMs: piped.length > 0 ? pair(piped) : null,
    streams: input.streams ?? 1,
  };
  if (!input.diarization) {
    return {
      ...base,
      accuracyTime: null,
      accuracySegments: null,
      unlabelled: 0,
      tokenAccuracy: null,
      mixedRate: null,
      hypSpeakers: null,
      flipsPerMinute: null,
      mapping: [],
      mappingMethod: null,
    };
  }
  const matrix = buildOverlapMatrix(input.finals, input.turns);
  const mapping = assignSpeakers(matrix, refSpeakers);
  const acc = attributionAccuracy(input.finals, input.turns, mapping.map);
  let tokenAccuracy: number | null = null;
  if (input.rawTokenSpans.length > 0) {
    const tokenMapping = assignSpeakers(buildOverlapMatrix(input.rawTokenSpans, input.turns), refSpeakers);
    tokenAccuracy = attributionAccuracy(input.rawTokenSpans, input.turns, tokenMapping.map).accuracyTime;
  }
  return {
    ...base,
    accuracyTime: acc.accuracyTime,
    accuracySegments: acc.accuracySegments,
    unlabelled: acc.unlabelled,
    tokenAccuracy,
    mixedRate: mixedSegmentRate(input.finals, input.turns),
    hypSpeakers: hypothesisSpeakerCount(input.finals),
    flipsPerMinute: labelFlipsPerMinute(input.partials, input.audioMs),
    mapping: [...mapping.map].map(([label, speaker]) => ({
      label,
      speaker,
      seconds: (mapping.overlapMs.get(label) ?? 0) / 1000,
    })),
    mappingMethod: mapping.method,
  };
}

/* ------------------------------------------------------------------ */
/* Plan, cost, arguments                                               */
/* ------------------------------------------------------------------ */

export interface RunSpec {
  name: string;
  diarization: boolean;
  maxEndpointDelayMs: number;
}

/** `off@1000` (baseline) plus one `on@<delay>` per requested delay. */
export function planRuns(delays: readonly number[]): RunSpec[] {
  return [
    { name: 'off@1000', diarization: false, maxEndpointDelayMs: 1000 },
    ...delays.map((d) => ({ name: `on@${d}`, diarization: true, maxEndpointDelayMs: d })),
  ];
}

/** Real-time STT price, 2026-12-02 (DECISIONS §6.1): $0.12 per audio hour. */
export const STT_USD_PER_AUDIO_MINUTE = 0.002;
/** Rough Haiku translation cost per audio minute and run (about $0.01 for 15 audio minutes, ARCHITECTURE §15.6). */
export const TRANSLATE_USD_PER_AUDIO_MINUTE = 0.0007;

export interface CostEstimate {
  audioMinutes: number;
  runs: number;
  sttUsd: number;
  translateUsd: number;
  totalUsd: number;
  /** Wall time: sum of all runs when sequential, the longest recording per recording when parallel. */
  wallMinutes: number;
}

export function estimateCost(recordingMinutes: readonly number[], runsPerRecording: number, translate: boolean, parallel: boolean): CostEstimate {
  const audio = recordingMinutes.reduce((a, b) => a + b, 0);
  const audioMinutes = audio * runsPerRecording;
  const sttUsd = audioMinutes * STT_USD_PER_AUDIO_MINUTE;
  const translateUsd = translate ? audioMinutes * TRANSLATE_USD_PER_AUDIO_MINUTE : 0;
  return {
    audioMinutes,
    runs: recordingMinutes.length * runsPerRecording,
    sttUsd,
    translateUsd,
    totalUsd: sttUsd + translateUsd,
    wallMinutes: parallel ? audio : audioMinutes,
  };
}

export interface EvalArgs {
  audio: string[];
  ref: string[];
  hints: string[];
  delays: number[];
  translate: boolean;
  parallel: boolean;
  verbose: boolean;
  dumpTokens: string | null;
  out: string | null;
  yes: boolean;
}

const VALUE_FLAGS = new Set(['--audio', '--ref', '--hints', '--delays', '--dump-tokens', '--out']);
const BOOL_FLAGS = new Set(['--translate', '--parallel', '--verbose', '--yes']);

/** Parse the command line. Returns an error text instead of throwing so the caller can print usage. */
export function parseEvalArgs(argv: readonly string[]): { args: EvalArgs } | { error: string } {
  const args: EvalArgs = {
    audio: [], ref: [], hints: ['tr', 'en'], delays: [1000, 2000], translate: false, parallel: false, verbose: false,
    dumpTokens: null, out: null, yes: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const flag = argv[i] as string;
    if (BOOL_FLAGS.has(flag)) {
      if (flag === '--translate') args.translate = true;
      else if (flag === '--parallel') args.parallel = true;
      else if (flag === '--verbose') args.verbose = true;
      else args.yes = true;
      continue;
    }
    if (!VALUE_FLAGS.has(flag)) return { error: `unknown argument "${flag}"` };
    const value = argv[++i];
    if (value === undefined || value.startsWith('--')) return { error: `${flag} needs a value` };
    if (flag === '--audio') args.audio.push(value);
    else if (flag === '--ref') args.ref.push(value);
    else if (flag === '--hints') args.hints = value.split(',').map((s) => s.trim()).filter(Boolean);
    else if (flag === '--delays') {
      const delays = value.split(',').map((s) => Number(s.trim()));
      if (delays.length === 0 || delays.some((d) => !Number.isInteger(d) || d < 500 || d > 3000)) {
        return { error: '--delays must be integers between 500 and 3000 (ms), comma separated' };
      }
      args.delays = [...new Set(delays)];
    } else if (flag === '--dump-tokens') args.dumpTokens = value;
    else args.out = value;
  }
  if (args.audio.length === 0) return { error: 'at least one --audio <file.wav> with its --ref is required' };
  if (args.audio.length !== args.ref.length) return { error: `--audio and --ref must be given the same number of times (${args.audio.length} vs ${args.ref.length})` };
  if (args.hints.length === 0) return { error: '--hints needs at least one language code' };
  return { args };
}

/* ------------------------------------------------------------------ */
/* Verdict and report                                                  */
/* ------------------------------------------------------------------ */

export const RULE = {
  accuracy: 0.85,
  speakerCountTolerance: 1,
  pipelineP95Ms: 3000,
  sttFinalP95WithoutTranslateMs: 1300,
  sttFinalP95WorseThanOffMs: 300,
} as const;

export interface Verdict {
  passes: boolean;
  reasons: string[];
}

/** The pre-registered default rule (DECISIONS §6.2) for one recording's `on@1000` run against its `off@1000` baseline. */
export function verdictFor(on: RunMetrics, off: RunMetrics | null, translated: boolean): Verdict {
  const reasons: string[] = [];
  if (on.accuracyTime === null || Number.isNaN(on.accuracyTime)) reasons.push('no attribution accuracy (no labelled finals)');
  else if (on.accuracyTime < RULE.accuracy) reasons.push(`accuracy ${(on.accuracyTime * 100).toFixed(1)}% < 85%`);
  if (on.hypSpeakers === null || Math.abs(on.hypSpeakers - on.refSpeakers) > RULE.speakerCountTolerance) {
    reasons.push(`speaker count ${on.hypSpeakers ?? '-'} vs reference ${on.refSpeakers} (more than +-1)`);
  }
  if (translated && on.pipelineMs) {
    if (on.pipelineMs.p95 > RULE.pipelineP95Ms) reasons.push(`pipeline p95 ${Math.round(on.pipelineMs.p95)} ms > 3000 ms`);
  } else if (on.sttFinalMs.p95 > RULE.sttFinalP95WithoutTranslateMs) {
    reasons.push(`sttFinal p95 ${Math.round(on.sttFinalMs.p95)} ms > 1300 ms`);
  }
  if (off && on.sttFinalMs.p95 - off.sttFinalMs.p95 > RULE.sttFinalP95WorseThanOffMs) {
    reasons.push(`sttFinal p95 ${Math.round(on.sttFinalMs.p95 - off.sttFinalMs.p95)} ms worse than off@1000 (> 300 ms)`);
  }
  return { passes: reasons.length === 0, reasons };
}

const pct = (v: number | null): string => (v === null || Number.isNaN(v) ? '-' : `${(v * 100).toFixed(1)}%`);
const ms = (v: number | undefined): string => (v === undefined || !Number.isFinite(v) ? '-' : String(Math.round(v)));
const num = (v: number | null, digits = 1): string => (v === null || !Number.isFinite(v) ? '-' : v.toFixed(digits));

export function formatDuration(totalMs: number): string {
  const s = Math.round(totalMs / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The table of one recording (see ARCHITECTURE §15.6 for the shape). */
export function formatRecordingReport(
  name: string,
  audioMs: number,
  turns: readonly RefTurn[],
  runs: ReadonlyArray<{ name: string; metrics: RunMetrics }>,
): string[] {
  const lines = [
    `recording ${name}  ${formatDuration(audioMs)}  ref speakers ${referenceSpeakers(turns).length}  ref turns ${turns.length}`,
    ['run', 'finals', 'acc(time)', 'acc(seg)', 'mixed', 'hyp-spk', 'flips/min', 'sttFinal p50/p95', 'pipeline p50/p95', 'streams']
      .map((h, i) => (i === 0 ? h.padEnd(9) : h.padStart(i >= 7 && i < 9 ? 17 : 10)))
      .join(' '),
  ];
  for (const { name: runName, metrics: m } of runs) {
    lines.push(
      [
        runName.padEnd(9),
        String(m.finals).padStart(10),
        pct(m.accuracyTime).padStart(10),
        pct(m.accuracySegments).padStart(10),
        pct(m.mixedRate).padStart(10),
        (m.hypSpeakers === null ? '-' : String(m.hypSpeakers)).padStart(10),
        num(m.flipsPerMinute).padStart(10),
        `${ms(m.sttFinalMs.p50)}/${ms(m.sttFinalMs.p95)}`.padStart(17),
        (m.pipelineMs ? `${ms(m.pipelineMs.p50)}/${ms(m.pipelineMs.p95)}` : '-').padStart(17),
        String(m.streams).padStart(10),
      ].join(' '),
    );
  }
  for (const { name: runName, metrics: m } of runs) {
    if (m.mapping.length === 0) continue;
    const parts = m.mapping.map((x) => `"${x.label}"->${x.speaker} ${x.seconds.toFixed(1)}s`);
    lines.push(`mapping ${runName}: ${parts.join(', ')}${m.tokenAccuracy !== null ? `  (raw token accuracy ${pct(m.tokenAccuracy)})` : ''}`);
  }
  return lines;
}

/** The plan printed without --yes (and before a real run). */
export function formatPlan(
  recordings: ReadonlyArray<{ name: string; minutes: number; refSpeakers: number; turns: number }>,
  runs: readonly RunSpec[],
  cost: CostEstimate,
  opts: { translate: boolean; parallel: boolean },
): string[] {
  const lines = ['Diarization eval plan (nothing is sent without --yes):'];
  for (const r of recordings) {
    lines.push(`  recording ${r.name}: ${r.minutes.toFixed(1)} min, ${r.refSpeakers} reference speakers, ${r.turns} turns`);
  }
  lines.push(`  runs per recording: ${runs.map((r) => r.name).join(', ')} (${opts.parallel ? 'parallel' : 'sequential'}, real time)`);
  lines.push(`  audio streamed: ${cost.audioMinutes.toFixed(1)} min in ${cost.runs} runs${opts.translate ? ' + real Haiku translation per final' : ''}`);
  lines.push(
    `  estimated cost: $${cost.totalUsd.toFixed(3)} (STT $${cost.sttUsd.toFixed(3)}${opts.translate ? `, translation about $${cost.translateUsd.toFixed(3)}` : ''}), wall time about ${cost.wallMinutes.toFixed(0)} min`,
  );
  return lines;
}

/* ------------------------------------------------------------------ */
/* Parallel runs: stop everything when one fails                       */
/* ------------------------------------------------------------------ */

/**
 * Start all tasks at once. If any task rejects, the shared signal is aborted at once so the others stop streaming
 * (and stop billing); the function waits until every task has settled, then throws the first error. Tasks must
 * watch the signal and return or throw soon after it aborts.
 */
export async function runAllOrAbort<T>(tasks: ReadonlyArray<(signal: AbortSignal) => Promise<T>>): Promise<T[]> {
  const controller = new AbortController();
  let firstError: { error: unknown } | null = null;
  const settled = await Promise.all(
    tasks.map((task) =>
      task(controller.signal).then(
        (value) => ({ ok: true as const, value }),
        (error: unknown) => {
          firstError ??= { error };
          controller.abort();
          return { ok: false as const };
        },
      ),
    ),
  );
  if (firstError) throw (firstError as { error: unknown }).error;
  return settled.map((r) => (r as { ok: true; value: T }).value);
}
