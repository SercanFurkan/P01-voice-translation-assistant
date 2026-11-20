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
}

export const DEFAULT_COMMA_SPLIT_AFTER_MS = 8000;
export const DEFAULT_MAX_SEGMENT_MS = 15_000;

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
 * Within one `push()` all final events precede the partial event, so a final always comes
 * before any partial of the next segment.
 */
export class TokenAssembler {
  private readonly commaSplitAfterMs: number;
  private readonly maxSegmentMs: number;
  private pending: SonioxToken[] = [];
  private tail: SonioxToken[] = [];
  /** Text of the partial currently shown on the client ("" = nothing shown). */
  private shownPartial = '';
  private lastEndMs = 0;

  constructor(options: AssemblerOptions = {}) {
    this.commaSplitAfterMs = options.commaSplitAfterMs ?? DEFAULT_COMMA_SPLIT_AFTER_MS;
    this.maxSegmentMs = options.maxSegmentMs ?? DEFAULT_MAX_SEGMENT_MS;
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
        this.closeSegment(events);
        continue;
      }
      if (token.text.length === 0) continue;

      // Hard cut: a new word starts beyond the maximum segment length.
      if (this.pending.length > 0 && /^\s/u.test(token.text) && this.exceeds(token, this.maxSegmentMs)) {
        this.closeSegment(events);
      }
      this.pending.push(token);

      if (this.endsSentence() || this.isLongCommaSplit(token)) {
        this.closeSegment(events);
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
    this.closeSegment(events);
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

  private closeSegment(events: AssemblerEvent[]): void {
    const tokens = this.pending;
    this.pending = [];
    const text = joinText(tokens);
    if (text.length === 0) return;
    const startMs = firstDefined(tokens, 'start_ms') ?? this.lastEndMs;
    const endMs = lastDefined(tokens, 'end_ms') ?? startMs;
    this.lastEndMs = Math.max(this.lastEndMs, endMs);
    events.push({
      type: 'final',
      event: {
        text,
        language: majorityLanguage(tokens),
        startMs,
        endMs,
        confidence: averageConfidence(tokens),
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
    events.push({
      type: 'partial',
      event: {
        text,
        language: majorityLanguage(open),
        startMs: firstDefined(open, 'start_ms') ?? this.lastEndMs,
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
