import type { TokenSet } from '../crypto';
import type { IntegrationEndpoints } from '../endpoints';
import { asString, providerJson, ProviderHttpError, revokeStatus, type ExchangeResult, type OAuthProvider } from './types';

export const NOTION_VERSION = '2022-06-28';

export class NotionProvider implements OAuthProvider {
  readonly id = 'notion' as const;
  readonly scopes: readonly string[] = [];
  readonly usesPkce = false;

  constructor(
    private readonly creds: { clientId: string; clientSecret: string },
    private readonly endpoints: IntegrationEndpoints['notion'],
    private readonly now: () => number = Date.now,
  ) {}

  private get basic(): string {
    return `Basic ${Buffer.from(`${this.creds.clientId}:${this.creds.clientSecret}`).toString('base64')}`;
  }

  private headers(): Record<string, string> {
    return { Authorization: this.basic, 'Content-Type': 'application/json', 'Notion-Version': NOTION_VERSION };
  }

  authorizeUrl(input: { state: string; redirectUri: string }): string {
    const url = new URL(this.endpoints.authorizeUrl);
    url.searchParams.set('client_id', this.creds.clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('owner', 'user');
    url.searchParams.set('redirect_uri', input.redirectUri);
    url.searchParams.set('state', input.state);
    return url.toString();
  }

  private toTokens(body: Record<string, unknown>, previous?: TokenSet): TokenSet {
    const accessToken = asString(body.access_token);
    if (!accessToken) throw new ProviderHttpError(0);
    const refreshToken = asString(body.refresh_token) ?? previous?.refreshToken;
    const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : undefined;
    return {
      accessToken,
      ...(refreshToken ? { refreshToken } : {}),
      ...(expiresIn !== undefined ? { expiresAt: this.now() + expiresIn * 1000 } : {}),
    };
  }

  async exchangeCode(input: { code: string; redirectUri: string }): Promise<ExchangeResult> {
    const body = await providerJson(`${this.endpoints.apiBase}/v1/oauth/token`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ grant_type: 'authorization_code', code: input.code, redirect_uri: input.redirectUri }),
    });
    return { tokens: this.toTokens(body), accountLabel: asString(body.workspace_name) ?? null };
  }

  async refresh(tokens: TokenSet): Promise<TokenSet> {
    if (!tokens.refreshToken) throw new ProviderHttpError(401);
    const body = await providerJson(`${this.endpoints.apiBase}/v1/oauth/token`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ grant_type: 'refresh_token', refresh_token: tokens.refreshToken }),
    });
    return this.toTokens(body, tokens);
  }

  revoke(tokens: TokenSet): Promise<number | null> {
    return revokeStatus(`${this.endpoints.apiBase}/v1/oauth/revoke`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify({ token: tokens.accessToken }),
    });
  }
}
