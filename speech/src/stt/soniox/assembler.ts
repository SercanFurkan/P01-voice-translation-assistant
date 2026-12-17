import { LANGUAGE_CODES } from '@p01/shared';
import type { LanguageCode, SttFinalEvent, SttPartialEvent } from '@p01/shared';
import { END_TOKEN, FIN_TOKEN } from './messages';
import type { SonioxToken } from './messages';

export type AssemblerEvent =
  | { type: 'partial'; event: SttPartialEvent }
  | { type: 'final'; event: SttFinalEvent };

export interface AssemblerOptions {
  /** A comma ends the segment once it is longer than this. Default 8000 ms. */
  commaSplitAfterMs?: number;
  /** Hard cut at the next word boundary once the segment is longer than this. Default 15000 ms. */
  maxSegmentMs?: number;
  /**
   * A pause of at least this long before a short run of another speaker can mark a real turn (DEFAULT_TURN_GAP_MS).
   * 0 (or any value that is not a positive finite number, e.g. `Infinity`) disables the rule: the old behaviour,
   * short runs are always absorbed / kept (env STT_TURN_GAP_MS=0 or "off").
   */
  turnGapMs?: number;
}

export const DEFAULT_COMMA_SPLIT_AFTER_MS = 8000;
export const DEFAULT_MAX_SEGMENT_MS = 15_000;
/** A speaker run shorter than this never splits a segment (ARCHITECTURE §17.4: unstable labels). */
export const MIN_SPEAKER_RUN_MS = 500;
/**
 * A run of another speaker shorter than MIN_SPEAKER_RUN_MS is still a real turn only when it is a self-contained
 * reply (see `isSelfContainedReply`: a short answer such as "Yes" / "Tamam", or, in the middle of a segment, a run
 * that ends a sentence) AND it starts a new word after a pause of at least this long. Label flips on ordinary words
 * after a normal pause ("I think · maybe · we should ship.", "We ship on · Friday.") stay in the segment (D10).
 */
export const DEFAULT_TURN_GAP_MS = 650;
/**
 * Words that can be a whole reply on their own (lower case, compared without punctuation). A short run made only of
 * these (at most MAX_SHORT_ANSWER_WORDS words) counts as a reply.
 */
export const SHORT_ANSWERS: ReadonlySet<string> = new Set([
  'yes', 'yeah', 'yep', 'yup', 'no', 'nope', 'nah', 'right', 'okay', 'ok', 'sure', 'mhm', 'mm-hmm', 'uh-huh', 'hmm',
  'exactly', 'absolutely', 'correct', 'thanks', 'agreed', 'definitely',
  'evet', 'hayır', 'hayir', 'tamam', 'peki', 'olur', 'aynen', 'kesinlikle', 'doğru', 'dogru', 'tabii', 'tabi', 'yok',
  'teşekkürler', 'sağol', 'sağ', 'ol', 'anladım',
]);
export const MAX_SHORT_ANSWER_WORDS = 3;
const SENTENCE_END = /[.?!…]["'”’»)\]]*$/u;
/** Longest raw speaker label we accept; longer labels are ignored. */
export const MAX_SPEAKER_LABEL_LENGTH = 16;

/** Words that end in "." without ending the sentence. Compared lower-case, without trailing dots. */
const ABBREVIATIONS: ReadonlySet<string> = new Set([
  'mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'vs', 'e.g', 'i.e', 'inc', 'ltd', 'sn', 'bkz', 'approx',
]);

const LANGUAGE_SET: ReadonlySet<string> = new Set<string>(LANGUAGE_CODES);
const CLOSERS = /["'”’»)\]]+$/u;
const LETTERS_OR_DIGITS = /[\p{L}\p{N}]/gu;

/**
 * Turns the Soniox token stream into partial/final segment events (ARCHITECTURE §3 step 3).
 * Pure and synchronous: `push()` takes one server message and returns the events it caused.
 *
 * Model: final tokens are delivered once, in order, and accumulate in `pending` (the open
 * segment). Non-final tokens of a message are the complete current tail and replace the previous
 * tail. A segment is closed ("final event") at:
 *   - `<end>` (endpoint) or `<fin>` (manual finalize): everything pending;
 *   - sentence-final punctuation `. ? ! …` in a final token (not after a digit, e.g. "3.5" or
 *     "3. madde", and not after a known abbreviation such as "Dr.");
 *   - a comma, once the segment is longer than `commaSplitAfterMs`;
 *   - a hard cut before the first word that starts after `maxSegmentMs`.
 *   - a speaker change (only when tokens carry `speaker`): a run of another speaker that lasts
 *     at least `MIN_SPEAKER_RUN_MS` closes the segment before that run (ARCHITECTURE §17.4).
 * Within one `push()` all final events precede the partial event, so a final always comes
 * before any partial of the next segment.
 *
 * Speaker labels are opaque and stream-scoped. A token without a label inherits the previous
 * token's speaker in the open segment. A segment's speaker is the majority by token duration.
 * Without labels no event carries a `speaker` key.
 */
export class TokenAssembler {
  private readonly commaSplitAfterMs: number;
  private readonly maxSegmentMs: number;
  private readonly turnGapMs: number;
  private pending: SonioxToken[] = [];
  private tail: SonioxToken[] = [];
  /** Text of the partial currently shown on the client ("" = nothing shown). */
  private shownPartial = '';
  private lastEndMs = 0;

  constructor(options: AssemblerOptions = {}) {
    this.commaSplitAfterMs = options.commaSplitAfterMs ?? DEFAULT_COMMA_SPLIT_AFTER_MS;
    this.maxSegmentMs = options.maxSegmentMs ?? DEFAULT_MAX_SEGMENT_MS;
    const gap = options.turnGapMs ?? DEFAULT_TURN_GAP_MS;
    this.turnGapMs = Number.isFinite(gap) && gap > 0 ? gap : 0;
  }

  /** Process the tokens of one server message. */
  push(tokens: readonly SonioxToken[]): AssemblerEvent[] {
    const events: AssemblerEvent[] = [];
    const nonFinal: SonioxToken[] = [];

    for (const token of tokens) {
      if (token.translation_status === 'translation') continue; // we never ask for it; ignore defensively
      if (token.is_final !== true) {
        if (token.text !== END_TOKEN && token.text !== FIN_TOKEN) nonFinal.push(token);
        continue;
      }
      if (token.text === END_TOKEN || token.text === FIN_TOKEN) {
        this.closeWithTurns(events);
        continue;
      }
      if (token.text.length === 0) continue;

      // Hard cut: a new word starts beyond the maximum segment length.
      if (this.pending.length > 0 && /^\s/u.test(token.text) && this.exceeds(token, this.maxSegmentMs)) {
        this.closeSegment(events);
      }
      this.pending.push(token);
      this.splitOnSpeakerChange(events);

      if (this.endsSentence() || this.isLongCommaSplit(token)) {
        this.closeWithTurns(events);
      }
    }

    this.tail = nonFinal;
    this.emitPartial(events);
    return events;
  }

  /**
   * Stream ended (after `finished`): close what is left as a final segment.
   * `includeNonFinal` also promotes the last non-final tail (use after a graceful end).
   */
  flush(includeNonFinal = true): AssemblerEvent[] {
    const events: AssemblerEvent[] = [];
    if (includeNonFinal) {
      this.pending.push(...this.tail.filter((t) => t.text.length > 0));
    }
    this.tail = [];
    this.closeWithTurns(events);
    this.emitPartial(events);
    return events;
  }

  /** Forget everything (e.g. before reusing the instance for a new stream). */
  reset(): void {
    this.pending = [];
    this.tail = [];
    this.shownPartial = '';
    this.lastEndMs = 0;
  }

  /* ----------------------------------------------------------------- */

  /**
   * If the trailing run of the open segment belongs to a speaker other than the segment's first
   * run and lasts >= MIN_SPEAKER_RUN_MS, close the segment before that run. Shorter runs stay.
   */
  private splitOnSpeakerChange(events: AssemblerEvent[]): void {
    const speakers = resolveSpeakers(this.pending);
    const last = speakers[speakers.length - 1];
    // The segment's first run is the first DEFINED label: unlabeled leading tokens must not disable splitting.
    const first = speakers.find((x) => x !== undefined);
    if (this.splitShortTurn(events, speakers, first)) return;
    if (last === undefined || first === undefined || last === first) return;
    let runStart = speakers.length - 1;
    while (runStart > 0 && speakers[runStart - 1] === last) runStart--;
    if (runStart === 0) return;
    const run = this.pending.slice(runStart);
    const startMs = firstDefined(run, 'start_ms');
    const endMs = lastDefined(run, 'end_ms');
    if (startMs === undefined || endMs === undefined || endMs - startMs < MIN_SPEAKER_RUN_MS) return;
    // Leading short run(s): labels are least stable at the start of a turn. If everything before this run lasts
    // under MIN_SPEAKER_RUN_MS it is absorbed (takes this run's speaker) instead of becoming a tiny segment.
    // A lead separated from the run by a pause is a real short turn ("Right." ... "So we ...") and keeps its speaker.
    const lead = this.pending.slice(0, runStart);
    const leadStart = firstDefined(lead, 'start_ms');
    const leadEnd = lastDefined(lead, 'end_ms');
    if (leadStart !== undefined && leadEnd !== undefined && leadEnd - leadStart < MIN_SPEAKER_RUN_MS && !(this.isTurnAt(runStart) && isSelfContainedReply(lead, false))) {
      for (let i = 0; i < runStart; i++) this.pending[i] = { ...(this.pending[i] as SonioxToken), speaker: last };
      return;
    }
    this.closeSegment(events, runStart);
  }

  /**
   * The token just pushed starts a new run and the run before it is a short run of another speaker than the
   * segment's first run, with a pause before it and after it ("... a bike" [pause] "Yes" [pause] "really?"): that run
   * is a real turn. Close the segment before it and the run itself. Returns true if it split.
   */
  private splitShortTurn(events: AssemblerEvent[], speakers: (string | undefined)[], first: string | undefined): boolean {
    const n = speakers.length;
    if (n < 3 || first === undefined || speakers[n - 1] === speakers[n - 2]) return false;
    const label = speakers[n - 2];
    if (label === undefined || label === first) return false;
    let start = n - 2;
    while (start > 0 && speakers[start - 1] === label) start--;
    if (start === 0 || !this.isTurnAt(start) || !this.isTurnAt(n - 1)) return false;
    if (!isSelfContainedReply(this.pending.slice(start, n - 1), true)) return false;
    this.closeSegment(events, start);
    this.closeSegment(events, n - 1 - start);
    return true;
  }

  /**
   * Close everything pending. If the last run belongs to another speaker than the segment's first run and starts
   * after a pause (`isTurnAt`), it is closed as its own segment first, so a short reply is not hidden by the
   * majority rule. Short runs without a pause stay in the segment (unstable labels, ARCHITECTURE §17.4).
   */
  private closeWithTurns(events: AssemblerEvent[]): void {
    const speakers = resolveSpeakers(this.pending);
    const last = speakers[speakers.length - 1];
    const first = speakers.find((x) => x !== undefined);
    if (last !== undefined && first !== undefined && last !== first) {
      let runStart = speakers.length - 1;
      while (runStart > 0 && speakers[runStart - 1] === last) runStart--;
      // At a close the punctuation that closes the segment is in the run ("We ship on · Friday."), so it proves
      // nothing here: only a short answer counts.
      if (runStart > 0 && this.isTurnAt(runStart) && isSelfContainedReply(this.pending.slice(runStart), false)) {
        this.closeSegment(events, runStart);
      }
    }
    this.closeSegment(events);
  }

  /** True if pending[index] starts a new word at least `turnGapMs` after the previous timed token ended. */
  private isTurnAt(index: number): boolean {
    if (this.turnGapMs <= 0) return false;
    const token = this.pending[index];
    if (!token || !/^\s/u.test(token.text) || typeof token.start_ms !== 'number') return false;
    const before = lastDefined(this.pending.slice(0, index), 'end_ms');
    return before !== undefined && token.start_ms - before >= this.turnGapMs;
  }

  /** Close the first `count` pending tokens (default: all) as a final segment. */
  private closeSegment(events: AssemblerEvent[], count = this.pending.length): void {
    const tokens = this.pending.slice(0, count);
    this.pending = this.pending.slice(count);
    const text = joinText(tokens);
    if (text.length === 0) return;
    const startMs = firstDefined(tokens, 'start_ms') ?? this.lastEndMs;
    const endMs = lastDefined(tokens, 'end_ms') ?? startMs;
    this.lastEndMs = Math.max(this.lastEndMs, endMs);
    const speaker = majoritySpeaker(tokens);
    events.push({
      type: 'final',
      event: {
        text,
        language: majorityLanguage(tokens),
        startMs,
        endMs,
        confidence: averageConfidence(tokens),
        ...(speaker !== undefined ? { speaker } : {}),
      },
    });
    // A final closes the open segment on the client: nothing is shown any more.
    this.shownPartial = '';
  }

  private emitPartial(events: AssemblerEvent[]): void {
    const open = [...this.pending, ...this.tail];
    const text = joinText(open);
    if (text === this.shownPartial) return;
    this.shownPartial = text;
    if (text.length === 0) {
      events.push({ type: 'partial', event: { text: '', language: null, startMs: this.lastEndMs } });
      return;
    }
    const speaker = majoritySpeaker(open);
    events.push({
      type: 'partial',
      event: {
        text,
        language: majorityLanguage(open),
        startMs: firstDefined(open, 'start_ms') ?? this.lastEndMs,
        ...(speaker !== undefined ? { speaker } : {}),
      },
    });
  }

  /** True if the pending text now ends with a sentence-final mark that really ends a sentence. */
  private endsSentence(): boolean {
    const text = joinText(this.pending).replace(CLOSERS, '');
    const last = text.charAt(text.length - 1);
    if (last === '?' || last === '!' || last === '…') return true;
    if (last !== '.') return false;
    const before = text.charAt(text.length - 2);
    if (/\p{N}/u.test(before)) return false; // "3.5", "3. madde"
    const lastWord = (text.split(/\s+/u).pop() ?? '').toLowerCase().replace(/\.+$/u, '');
    if (ABBREVIATIONS.has(lastWord)) return false;
    return true;
  }

  private isLongCommaSplit(token: SonioxToken): boolean {
    if (!token.text.trimEnd().endsWith(',')) return false;
    return this.exceeds(token, this.commaSplitAfterMs, true);
  }

  /** Whether `token` lies beyond `limitMs` from the start of the pending segment. */
  private exceeds(token: SonioxToken, limitMs: number, useEnd = false): boolean {
    const start = firstDefined(this.pending, 'start_ms');
    const at = useEnd ? (token.end_ms ?? token.start_ms) : token.start_ms;
    if (start === undefined || at === undefined) return false;
    return at - start > limitMs;
  }
}

/* ------------------------------------------------------------------ */
/* Helpers (exported for tests)                                        */
/* ------------------------------------------------------------------ */

/**
 * Whether a short run reads as a whole reply: at most MAX_SHORT_ANSWER_WORDS words that are all SHORT_ANSWERS
 * ("Yes", "Oh no" does not count, "Okay, sure." does), or, when `sentenceEndCounts`, any run that ends with
 * sentence punctuation (used in the middle of a segment, where that punctuation is the run's own).
 */
export function isSelfContainedReply(tokens: readonly SonioxToken[], sentenceEndCounts: boolean): boolean {
  const text = joinText(tokens);
  if (!text.match(LETTERS_OR_DIGITS)) return false;
  if (sentenceEndCounts && SENTENCE_END.test(text)) return true;
  const words = text
    .split(/\s+/u)
    .map((w) => w.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, ''))
    .filter((w) => w.length > 0);
  // Both lower-casings: Turkish "I" -> "ı" (HAYIR) and English "I" -> "i" (RIGHT).
  const known = (w: string) => SHORT_ANSWERS.has(w.toLowerCase()) || SHORT_ANSWERS.has(w.toLocaleLowerCase('tr'));
  return words.length > 0 && words.length <= MAX_SHORT_ANSWER_WORDS && words.every(known);
}

export function joinText(tokens: readonly SonioxToken[]): string {
  return tokens.map((t) => t.text).join('').trim();
}

function firstDefined(tokens: readonly SonioxToken[], key: 'start_ms' | 'end_ms'): number | undefined {
  for (const t of tokens) if (typeof t[key] === 'number') return t[key];
  return undefined;
}

function lastDefined(tokens: readonly SonioxToken[], key: 'start_ms' | 'end_ms'): number | undefined {
  for (let i = tokens.length - 1; i >= 0; i--) {
    const v = (tokens[i] as SonioxToken)[key];
    if (typeof v === 'number') return v;
  }
  return undefined;
}

/**
 * Language with the most letters/digits among the tokens (ties: the language seen first).
 * Null if no token has a supported language.
 */
export function majorityLanguage(tokens: readonly SonioxToken[]): LanguageCode | null {
  const weights = new Map<string, number>();
  for (const t of tokens) {
    if (!t.language) continue;
    const lang = t.language.toLowerCase().split('-')[0] ?? '';
    const weight = t.text.match(LETTERS_OR_DIGITS)?.length ?? 0;
    weights.set(lang, (weights.get(lang) ?? 0) + weight);
  }
  let best: string | null = null;
  let bestWeight = -1;
  for (const [lang, weight] of weights) {
    if (weight > bestWeight) {
      best = lang;
      bestWeight = weight;
    }
  }
  return best !== null && LANGUAGE_SET.has(best) ? (best as LanguageCode) : null;
}

/** Mean confidence of the tokens that report one, rounded to 4 decimals; null if none do. */
export function averageConfidence(tokens: readonly SonioxToken[]): number | null {
  const values = tokens.map((t) => t.confidence).filter((c): c is number => typeof c === 'number');
  if (values.length === 0) return null;
  const mean = values.reduce((a, b) => a + b, 0) / values.length;
  return Math.round(mean * 10_000) / 10_000;
}

/** A usable raw speaker label: a non-empty string of at most MAX_SPEAKER_LABEL_LENGTH chars. */
function validLabel(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 && value.length <= MAX_SPEAKER_LABEL_LENGTH ? value : undefined;
}

/** Speaker per token; a token without a usable label inherits the previous token's speaker. */
export function resolveSpeakers(tokens: readonly SonioxToken[]): (string | undefined)[] {
  const out: (string | undefined)[] = [];
  let current: string | undefined;
  for (const t of tokens) {
    current = validLabel(t.speaker) ?? current;
    out.push(current);
  }
  return out;
}

/**
 * Speaker with the most audio (sum of `end_ms - start_ms`) among the tokens; ties: the speaker
 * seen first. Undefined if no token has a speaker.
 */
export function majoritySpeaker(tokens: readonly SonioxToken[]): string | undefined {
  const speakers = resolveSpeakers(tokens);
  const weights = new Map<string, number>();
  tokens.forEach((t, i) => {
    const s = speakers[i];
    if (s === undefined) return;
    const dur = typeof t.start_ms === 'number' && typeof t.end_ms === 'number' ? Math.max(0, t.end_ms - t.start_ms) : 0;
    weights.set(s, (weights.get(s) ?? 0) + dur);
  });
  let best: string | undefined;
  let bestWeight = -1;
  for (const [s, w] of weights) {
    if (w > bestWeight) {
      best = s;
      bestWeight = w;
    }
  }
  return best;
}
