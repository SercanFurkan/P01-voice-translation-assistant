/**
 * List prices used for the cost estimate (ARCHITECTURE 21.7, DECISIONS 2/5/9.6). Estimates only: the provider's
 * invoice is the truth. Update the constants and PRICES_CHECKED_AT together when prices change.
 */
export const PRICES_CHECKED_AT = '2026-12-04';

export interface LlmPrice {
  /** USD per million input tokens (equals micro-USD per token). */
  inUsdPerMTok: number;
  /** USD per million output tokens. */
  outUsdPerMTok: number;
}

export interface UsagePrices {
  /** Speech recognition, USD per audio hour, by model id. */
  sttUsdPerHour: Record<string, number>;
  llm: Record<string, LlmPrice>;
}

export const DEFAULT_PRICES: UsagePrices = {
  // Async (file) price for the post-meeting speaker pass (ARCHITECTURE §17.13): soniox.com/pricing, checked 2026-12-17.
  sttUsdPerHour: { 'stt-rt-v6': 0.12, 'stt-async-v6': 0.1 },
  llm: {
    'claude-haiku-5-5': { inUsdPerMTok: 0.1, outUsdPerMTok: 0.5 },
    'claude-sonnet-5-5': { inUsdPerMTok: 2, outUsdPerMTok: 10 },
    'claude-opus-5-5': { inUsdPerMTok: 4, outUsdPerMTok: 20 },
  },
};

/** Most expensive entry: the fallback for a model id missing from the table (conservative). */
export function maxLlmPrice(prices: UsagePrices): LlmPrice {
  let best: LlmPrice = { inUsdPerMTok: 0, outUsdPerMTok: 0 };
  for (const p of Object.values(prices.llm)) {
    if (p.inUsdPerMTok + p.outUsdPerMTok > best.inUsdPerMTok + best.outUsdPerMTok) best = p;
  }
  return best;
}

export function maxSttPrice(prices: UsagePrices): number {
  return Math.max(0, ...Object.values(prices.sttUsdPerHour));
}

/** Token estimate when the translator reports nothing: ceil(utf8Bytes / 3). */
export function estimateTokens(text: string): number {
  return Math.ceil(Buffer.byteLength(text, 'utf8') / 3);
}

/** Input/output estimate of one translation call (ARCHITECTURE 21.7). */
export function estimateTranslationUsage(text: string, context: readonly string[], translation: string): { inputTokens: number; outputTokens: number } {
  let input = 150 + estimateTokens(text);
  for (const line of context) input += estimateTokens(line);
  return { inputTokens: input, outputTokens: estimateTokens(translation) };
}
