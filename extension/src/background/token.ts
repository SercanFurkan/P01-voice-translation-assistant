import type { ExtensionPairPollResponse, ExtensionPairStartResponse, ExtensionTokenResponse } from '@p01/shared';
import type { PairingView } from '../messages';

/** Refresh a token that expires within this window. */
export const TOKEN_REFRESH_MARGIN_MS = 10 * 60_000;
export const PAIR_POLL_MS = 2000;

interface StoredToken {
  token: string;
  expiresAt: string;
}

export interface TokenDeps {
  backendUrl: string;
  /** chrome.storage.session: cleared when the browser closes; never synced. */
  storage: chrome.storage.StorageArea;
  fetch: typeof fetch;
  now?: () => number;
  setTimeout?: (fn: () => void, ms: number) => unknown;
}

/**
 * Extension credential (ARCHITECTURE §14.5). First choice: the logged-in web app's cookie
 * (POST /api/extension/token with credentials). Fallback: pairing code typed at /app/pair.
 * The token lives only in chrome.storage.session and in memory; never in a URL or a log.
 */
export class TokenProvider {
  private readonly now: () => number;
  private readonly later: (fn: () => void, ms: number) => unknown;
  private pairing: (PairingView & { pairingId: string; pollToken: string }) | null = null;

  constructor(private readonly deps: TokenDeps) {
    this.now = deps.now ?? Date.now;
    this.later = deps.setTimeout ?? ((fn, ms) => setTimeout(fn, ms));
  }

  /** A valid token (refreshed when close to expiry), or null when the user must log in / pair. */
  async getToken(): Promise<string | null> {
    const stored = (await this.deps.storage.get('extToken')).extToken as StoredToken | undefined;
    if (stored && Date.parse(stored.expiresAt) - this.now() > TOKEN_REFRESH_MARGIN_MS) return stored.token;
    try {
      const res = await this.deps.fetch(`${this.deps.backendUrl}/api/extension/token`, { method: 'POST', credentials: 'include' });
      if (res.status === 201) {
        const body = (await res.json()) as ExtensionTokenResponse;
        await this.store(body);
        return body.token;
      }
    } catch {
      /* backend unreachable: fall through */
    }
    // An almost-expired token still works for a short meeting start; the server rejects it once expired.
    return stored && Date.parse(stored.expiresAt) > this.now() ? stored.token : null;
  }

  async hasToken(): Promise<boolean> {
    const stored = (await this.deps.storage.get('extToken')).extToken as StoredToken | undefined;
    return !!stored && Date.parse(stored.expiresAt) > this.now();
  }

  currentPairing(): PairingView | null {
    if (!this.pairing || Date.parse(this.pairing.expiresAt) <= this.now()) return null;
    const { code, link, expiresAt } = this.pairing;
    return { code, link, expiresAt };
  }

  /** Starts the pairing fallback and polls until approved or expired. */
  async startPairing(): Promise<PairingView> {
    const res = await this.deps.fetch(`${this.deps.backendUrl}/api/extension/pair`, { method: 'POST' });
    if (res.status !== 201) throw new Error(`pairing failed (${res.status})`);
    const p = (await res.json()) as ExtensionPairStartResponse;
    this.pairing = {
      pairingId: p.pairingId,
      pollToken: p.pollToken,
      code: p.code,
      expiresAt: p.expiresAt,
      link: `${this.deps.backendUrl}/app/pair?id=${encodeURIComponent(p.pairingId)}`,
    };
    this.later(() => void this.poll(p.pairingId), PAIR_POLL_MS);
    return this.currentPairing()!;
  }

  /** Revoke the token on the server (best effort) and forget it. */
  async logout(): Promise<void> {
    const stored = (await this.deps.storage.get('extToken')).extToken as StoredToken | undefined;
    await this.deps.storage.remove('extToken');
    if (!stored) return;
    try {
      await this.deps.fetch(`${this.deps.backendUrl}/api/extension/token`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${stored.token}` },
      });
    } catch {
      /* offline: the token expires on its own */
    }
  }

  private async poll(pairingId: string): Promise<void> {
    const p = this.pairing;
    if (!p || p.pairingId !== pairingId || Date.parse(p.expiresAt) <= this.now()) return;
    try {
      const res = await this.deps.fetch(`${this.deps.backendUrl}/api/extension/pair/${encodeURIComponent(pairingId)}`, {
        headers: { Authorization: `Bearer ${p.pollToken}` },
      });
      if (res.status === 404) {
        this.pairing = null; // expired or locked
        return;
      }
      const body = (await res.json()) as ExtensionPairPollResponse;
      if (body.status === 'approved') {
        await this.store(body);
        this.pairing = null;
        return;
      }
    } catch {
      /* retry */
    }
    this.later(() => void this.poll(pairingId), PAIR_POLL_MS);
  }

  private async store(t: ExtensionTokenResponse): Promise<void> {
    const value: StoredToken = { token: t.token, expiresAt: t.expiresAt };
    await this.deps.storage.set({ extToken: value });
  }
}
