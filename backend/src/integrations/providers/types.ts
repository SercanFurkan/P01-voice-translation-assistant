import type { IntegrationProvider } from '@p01/shared';
import type { TokenSet } from '../crypto';

/** A provider HTTP call failed with this status (0 = network error / timeout). Never carries the response body. */
export class ProviderHttpError extends Error {
  constructor(
    readonly status: number,
    readonly retryAfterMs?: number,
  ) {
    super(status === 0 ? 'provider request failed' : `provider answered ${status}`);
    this.name = 'ProviderHttpError';
  }
}

export interface ExchangeResult {
  tokens: TokenSet;
  accountLabel: string | null;
}

export interface OAuthProvider {
  readonly id: IntegrationProvider;
  /** Scopes recorded on the connection. */
  readonly scopes: readonly string[];
  /** Whether the provider uses PKCE (a code verifier is generated at connect). */
  readonly usesPkce: boolean;
  authorizeUrl(input: { state: string; redirectUri: string; codeChallenge?: string }): string;
  exchangeCode(input: { code: string; redirectUri: string; codeVerifier?: string }): Promise<ExchangeResult>;
  /** Throws ProviderHttpError. 400/401 means the grant is no longer valid. */
  refresh(tokens: TokenSet): Promise<TokenSet>;
  /** Best effort. Returns the HTTP status, or null when the call failed. */
  revoke(tokens: TokenSet): Promise<number | null>;
}

export const PROVIDER_TIMEOUT_MS = 15_000;
export const REVOKE_TIMEOUT_MS = 5_000;

/** fetch wrapper: timeout, status → ProviderHttpError, JSON body of 2xx answers. Bodies of failures are dropped. */
export async function providerJson(url: string, init: RequestInit, timeoutMs = PROVIDER_TIMEOUT_MS): Promise<Record<string, unknown>> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  } catch {
    throw new ProviderHttpError(0);
  }
  if (!res.ok) {
    await res.body?.cancel().catch(() => undefined);
    throw new ProviderHttpError(res.status);
  }
  try {
    const body = (await res.json()) as unknown;
    return typeof body === 'object' && body !== null ? (body as Record<string, unknown>) : {};
  } catch {
    throw new ProviderHttpError(0);
  }
}

export async function revokeStatus(url: string, init: RequestInit): Promise<number | null> {
  try {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(REVOKE_TIMEOUT_MS) });
    await res.body?.cancel().catch(() => undefined);
    return res.status;
  } catch {
    return null;
  }
}

export const asString = (v: unknown): string | undefined => (typeof v === 'string' && v !== '' ? v : undefined);
