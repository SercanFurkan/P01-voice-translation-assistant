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

/** The provider of a stored connection is not configured on this server any more (client id/secret removed). */
export class ProviderNotConfiguredError extends Error {
  constructor() {
    super('The provider is not configured on this server.');
    this.name = 'ProviderNotConfiguredError';
  }
}

/** The row was replaced (reconnect/disconnect) while a refresh was in flight; nothing was written or marked. */
export class ConnectionChangedError extends Error {
  constructor() {
    super('The connection changed during the export; try again.');
    this.name = 'ConnectionChangedError';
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
  /** Own runner of Slack/webhook deliveries (§19.8). Same job store; `jobs.whenIdle` waits for it too. */
  deliveryJobs!: ExportJobRunner;
  private readonly providers = new Map<IntegrationProvider, OAuthProvider>();
  private readonly refreshing = new Map<string, Promise<{ tokens: TokenSet; ciphertext: string }>>();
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

  /** Refreshes in flight (tests). */
  get refreshCount(): number {
    return this.refreshing.size;
  }

  /** The AES key shared with the sharing feature (§19.1); null while disabled. */
  get encryptionKey(): Buffer | null {
    return this.options.config.enabled ? this.options.config.encryptionKey : null;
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

  /** Marks the connection; with `ciphertext` only while the row still holds it (CAS, §18.3). */
  markNeedsReauth(userId: string, id: IntegrationProvider, ciphertext?: string): void {
    if (this.store.setStatus(userId, id, 'needs_reauth', this.now(), ciphertext)) this.log.warn('integration needs reauth', { provider: id });
  }

  /** A usable access token together with the ciphertext it came from. See {@link accessToken}. */
  private async currentToken(userId: string, id: IntegrationProvider, forceRefresh: boolean): Promise<{ token: string; ciphertext: string }> {
    const row = this.store.find(userId, id);
    if (!row) throw new IntegrationAuthError('not_connected');
    if (row.status === 'needs_reauth') throw new IntegrationAuthError('needs_reauth');
    const tokens = decryptTokens(this.options.config.encryptionKey!, userId, id, row.tokenCiphertext);
    if (!tokens) {
      this.markNeedsReauth(userId, id, row.tokenCiphertext);
      throw new IntegrationAuthError('needs_reauth');
    }
    const expiring = tokens.expiresAt !== undefined && tokens.expiresAt - this.now() < REFRESH_SKEW_MS;
    if (!forceRefresh && !expiring) return { token: tokens.accessToken, ciphertext: row.tokenCiphertext };
    const next = await this.refresh(userId, id, tokens, row.tokenCiphertext);
    return { token: next.tokens.accessToken, ciphertext: next.ciphertext };
  }

  /**
   * A usable access token. Refreshes first when it expires within 60 s (or when `forceRefresh`, after a 401).
   * Throws IntegrationAuthError when the user has to reconnect; ProviderHttpError for other refresh failures.
   */
  async accessToken(userId: string, id: IntegrationProvider, opts: { forceRefresh?: boolean } = {}): Promise<string> {
    return (await this.currentToken(userId, id, opts.forceRefresh ?? false)).token;
  }

  /** Token access for the export clients (renewal after a 401 and `needs_reauth` handling). */
  tokenAccess(userId: string, id: IntegrationProvider): TokenAccess {
    let ciphertext: string | undefined;
    return {
      get: async (forceRefresh) => {
        const current = await this.currentToken(userId, id, forceRefresh);
        ciphertext = current.ciphertext;
        return current.token;
      },
      // CAS on the ciphertext this job used: a reconnect in between is never marked.
      fail: () => this.markNeedsReauth(userId, id, ciphertext),
    };
  }

  /**
   * Single flight per connection. A rejected grant (400/401, or no refresh token) marks the row `needs_reauth`,
   * and the new ciphertext is stored only if the row was not replaced meanwhile (reconnect/disconnect wins).
   */
  private refresh(userId: string, id: IntegrationProvider, tokens: TokenSet, oldCiphertext: string): Promise<{ tokens: TokenSet; ciphertext: string }> {
    const key = `${userId}:${id}:${oldCiphertext}`;
    const running = this.refreshing.get(key);
    if (running) return running;
    const task = (async () => {
      try {
        const provider = this.providers.get(id);
        if (!provider) throw new ProviderNotConfiguredError();
        const next = await provider.refresh(tokens);
        const ciphertext = encryptTokens(this.options.config.encryptionKey!, userId, id, next);
        if (!this.store.updateCiphertext(userId, id, ciphertext, oldCiphertext, this.now())) throw new ConnectionChangedError();
        return { tokens: next, ciphertext };
      } catch (err) {
        if (err instanceof ProviderHttpError && (err.status === 400 || err.status === 401)) {
          this.markNeedsReauth(userId, id, oldCiphertext);
          throw new IntegrationAuthError('needs_reauth');
        }
        throw err;
      }
    })();
    // Registered after the task started and cleaned up on settle, so even a synchronous failure leaves nothing behind.
    this.refreshing.set(key, task);
    const clear = (): void => {
      if (this.refreshing.get(key) === task) this.refreshing.delete(key);
    };
    task.then(clear, clear);
    return task;
  }
}
