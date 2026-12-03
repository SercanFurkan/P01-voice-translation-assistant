import type { TokenSet } from '../crypto';
import type { IntegrationEndpoints } from '../endpoints';
import { asString, providerJson, ProviderHttpError, revokeStatus, type ExchangeResult, type OAuthProvider } from './types';

export const GOOGLE_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive.file';

export class GoogleProvider implements OAuthProvider {
  readonly id = 'google-docs' as const;
  readonly scopes: readonly string[] = [GOOGLE_DRIVE_SCOPE];
  readonly usesPkce = true;

  constructor(
    private readonly creds: { clientId: string; clientSecret: string },
    private readonly endpoints: IntegrationEndpoints['google'],
    private readonly now: () => number = Date.now,
  ) {}

  authorizeUrl(input: { state: string; redirectUri: string; codeChallenge?: string }): string {
    const url = new URL(this.endpoints.authorizeUrl);
    const p = url.searchParams;
    p.set('client_id', this.creds.clientId);
    p.set('redirect_uri', input.redirectUri);
    p.set('response_type', 'code');
    p.set('scope', GOOGLE_DRIVE_SCOPE);
    p.set('access_type', 'offline');
    p.set('prompt', 'consent');
    p.set('state', input.state);
    if (input.codeChallenge) {
      p.set('code_challenge', input.codeChallenge);
      p.set('code_challenge_method', 'S256');
    }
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

  private form(fields: Record<string, string>): RequestInit {
    return {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams(fields).toString(),
    };
  }

  async exchangeCode(input: { code: string; redirectUri: string; codeVerifier?: string }): Promise<ExchangeResult> {
    const body = await providerJson(
      this.endpoints.tokenUrl,
      this.form({
        grant_type: 'authorization_code',
        code: input.code,
        redirect_uri: input.redirectUri,
        client_id: this.creds.clientId,
        client_secret: this.creds.clientSecret,
        ...(input.codeVerifier ? { code_verifier: input.codeVerifier } : {}),
      }),
    );
    return { tokens: this.toTokens(body), accountLabel: null };
  }

  async refresh(tokens: TokenSet): Promise<TokenSet> {
    if (!tokens.refreshToken) throw new ProviderHttpError(401);
    const body = await providerJson(
      this.endpoints.tokenUrl,
      this.form({
        grant_type: 'refresh_token',
        refresh_token: tokens.refreshToken,
        client_id: this.creds.clientId,
        client_secret: this.creds.clientSecret,
      }),
    );
    return this.toTokens(body, tokens);
  }

  revoke(tokens: TokenSet): Promise<number | null> {
    return revokeStatus(this.endpoints.revokeUrl, this.form({ token: tokens.refreshToken ?? tokens.accessToken }));
  }
}
