import { createHash, randomBytes } from 'node:crypto';
import { INTEGRATION_PROVIDERS, type IntegrationProvider, type IntegrationsResponse, type IntegrationSummary } from '@p01/shared';
import type { IntegrationsConfig } from '../config';
import type { Logger } from '../log';
import type { Database } from '../db/database';
import { decryptTokens, encryptTokens, type TokenSet } from './crypto';
import { resolveEndpoints, type IntegrationEndpointOverrides, type IntegrationEndpoints } from './endpoints';
import { OAuthStateStore } from './oauth-state';
import { GoogleProvider } from './providers/google';
import { NotionProvider } from './providers/notion';
import { ProviderHttpError, type OAuthProvider } from './providers/types';
import type { TokenAccess } from './http';
import type { ExportJobRunner } from './jobs';
import { ExportJobStore, IntegrationStore } from './stores';

/** The integration is missing, was revoked, or its token cannot be renewed: the user must reconnect. */
export class IntegrationAuthError extends Error {
  constructor(readonly reason: 'not_connected' | 'needs_reauth') {
    super(reason === 'not_connected' ? 'Integration is not connected.' : 'Integration needs to be reconnected.');
    this.name = 'IntegrationAuthError';
  }
}

export interface IntegrationServiceOptions {
  config: IntegrationsConfig;
  db: Database;
  log: Logger;
  endpoints?: IntegrationEndpointOverrides;
  now?: () => number;
}

/** Refresh an access token this long before it expires (§18.7). */
export const REFRESH_SKEW_MS = 60_000;

const challengeOf = (verifier: string): string => createHash('sha256').update(verifier).digest('base64url');

/**
 * Everything about provider connections: OAuth flow, encrypted token storage and token refresh.
 * With `enabled === false` (§18.2) nothing but `list()` may be used.
 */
export class IntegrationService {
  readonly store: IntegrationStore;
  readonly jobStore: ExportJobStore;
  readonly endpoints: IntegrationEndpoints;
  readonly states: OAuthStateStore;
  /** Set by the app once the session manager and the gateway exist. */
  jobs!: ExportJobRunner;
  private readonly providers = new Map<IntegrationProvider, OAuthProvider>();
  private readonly refreshing = new Map<string, Promise<TokenSet>>();
  private readonly now: () => number;
  private readonly log: Logger;

  constructor(private readonly options: IntegrationServiceOptions) {
    this.now = options.now ?? Date.now;
    this.log = options.log;
    this.store = new IntegrationStore(options.db);
    this.jobStore = new ExportJobStore(options.db);
    this.endpoints = resolveEndpoints(options.endpoints);
    this.states = new OAuthStateStore(this.now);
    // Nothing survives a restart in memory: pending jobs of the previous process can never finish (§18.3).
    const interrupted = this.jobStore.failPending(this.now());
    if (interrupted > 0) this.log.warn('export jobs interrupted by restart', { count: interrupted });
    const { config } = options;
    if (config.enabled) {
      if (config.notion) this.providers.set('notion', new NotionProvider(config.notion, this.endpoints.notion, this.now));
      if (config.google) this.providers.set('google-docs', new GoogleProvider(config.google, this.endpoints.google, this.now));
    }
  }

  get enabled(): boolean {
    return this.options.config.enabled;
  }

  provider(id: IntegrationProvider): OAuthProvider | null {
    return this.providers.get(id) ?? null;
  }

  redirectUri(id: IntegrationProvider): string {
    return `${this.options.config.redirectBaseUrl}/api/integrations/${id}/callback`;
  }

  /** Creates the state and returns the provider's authorize URL. */
  begin(userId: string, loginSessionHash: string, id: IntegrationProvider): string {
    const provider = this.providers.get(id)!;
    const codeVerifier = provider.usesPkce ? randomBytes(32).toString('base64url') : undefined;
    const state = this.states.create({ userId, loginSessionHash, provider: id, ...(codeVerifier ? { codeVerifier } : {}) });
    return provider.authorizeUrl({
      state,
      redirectUri: this.redirectUri(id),
      ...(codeVerifier ? { codeChallenge: challengeOf(codeVerifier) } : {}),
    });
  }

  /** Exchanges the code and stores the encrypted tokens. Throws ProviderHttpError when the exchange fails. */
  async complete(userId: string, id: IntegrationProvider, code: string, codeVerifier: string | undefined): Promise<void> {
    const provider = this.providers.get(id)!;
    const result = await provider.exchangeCode({ code, redirectUri: this.redirectUri(id), ...(codeVerifier ? { codeVerifier } : {}) });
    this.store.upsert({
      userId,
      provider: id,
      tokenCiphertext: encryptTokens(this.options.config.encryptionKey!, userId, id, result.tokens),
      scopes: [...provider.scopes],
      accountLabel: result.accountLabel,
      now: this.now(),
    });
  }

  list(userId: string | null): IntegrationsResponse {
    const rows = userId && this.enabled ? this.store.list(userId) : [];
    const providers: IntegrationSummary[] = INTEGRATION_PROVIDERS.map((id) => {
      const row = rows.find((r) => r.provider === id);
      return {
        provider: id,
        available: this.providers.has(id),
        status: row?.status ?? 'not_connected',
        accountLabel: row?.accountLabel ?? null,
        scopes: row?.scopes ?? [],
        connectedAt: row ? new Date(row.createdAt).toISOString() : null,
      };
    });
    return { enabled: this.enabled, providers };
  }

  /** Revoke at the provider (best effort), then delete the row. Idempotent. */
  async disconnect(userId: string, id: IntegrationProvider): Promise<void> {
    const row = this.store.find(userId, id);
    if (!row) return;
    const tokens = decryptTokens(this.options.config.encryptionKey!, userId, id, row.tokenCiphertext);
    const provider = this.providers.get(id);
    let revokeStatus: number | null = null;
    if (tokens && provider) revokeStatus = await provider.revoke(tokens);
    this.store.delete(userId, id);
    this.log.info('integration disconnected', { provider: id, revokeStatus });
  }

  markNeedsReauth(userId: string, id: IntegrationProvider): void {
    this.store.setStatus(userId, id, 'needs_reauth', this.now());
    this.log.warn('integration needs reauth', { provider: id });
  }

  /**
   * A usable access token. Refreshes first when it expires within 60 s (or when `forceRefresh`, after a 401).
   * Throws IntegrationAuthError when the user has to reconnect; ProviderHttpError for other refresh failures.
   */
  async accessToken(userId: string, id: IntegrationProvider, opts: { forceRefresh?: boolean } = {}): Promise<string> {
    const row = this.store.find(userId, id);
    if (!row) throw new IntegrationAuthError('not_connected');
    if (row.status === 'needs_reauth') throw new IntegrationAuthError('needs_reauth');
    const tokens = decryptTokens(this.options.config.encryptionKey!, userId, id, row.tokenCiphertext);
    if (!tokens) {
      this.markNeedsReauth(userId, id);
      throw new IntegrationAuthError('needs_reauth');
    }
    const expiring = tokens.expiresAt !== undefined && tokens.expiresAt - this.now() < REFRESH_SKEW_MS;
    if (!opts.forceRefresh && !expiring) return tokens.accessToken;
    return (await this.refresh(userId, id, tokens)).accessToken;
  }

  /** Token access for the export clients (renewal after a 401 and `needs_reauth` handling). */
  tokenAccess(userId: string, id: IntegrationProvider): TokenAccess {
    return {
      get: (forceRefresh) => this.accessToken(userId, id, { forceRefresh }),
      fail: () => this.markNeedsReauth(userId, id),
    };
  }

  /** Single flight per connection. A rejected grant (400/401, or no refresh token) marks the row `needs_reauth`. */
  private refresh(userId: string, id: IntegrationProvider, tokens: TokenSet): Promise<TokenSet> {
    const key = `${userId}:${id}`;
    const running = this.refreshing.get(key);
    if (running) return running;
    const task = (async () => {
      try {
        const next = await this.providers.get(id)!.refresh(tokens);
        this.store.updateCiphertext(userId, id, encryptTokens(this.options.config.encryptionKey!, userId, id, next), this.now());
        return next;
      } catch (err) {
        if (err instanceof ProviderHttpError && (err.status === 400 || err.status === 401)) {
          this.markNeedsReauth(userId, id);
          throw new IntegrationAuthError('needs_reauth');
        }
        throw err;
      } finally {
        this.refreshing.delete(key);
      }
    })();
    this.refreshing.set(key, task);
    return task;
  }
}
