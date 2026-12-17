/** Backend origin (build-time, VITE_BACKEND_URL). Must also be in the manifest's host_permissions. */
export const BACKEND_URL: string = (import.meta.env?.VITE_BACKEND_URL as string | undefined) ?? 'http://127.0.0.1:8787';

export function wsUrl(base: string = BACKEND_URL): string {
  return base.replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws';
}

/**
 * `GET /api/config` as the extension reads it. `features.platformSpeakers` is not in `@p01/shared` yet: the server sets
 * it to true once it accepts `meeting.participants` / `meeting.speaking` (protocol v3). Absent or false = never send them.
 */
export interface PlatformFeatures {
  features?: { platformSpeakers?: boolean };
}

/** Strictly `=== true`; anything else (missing, "true", 1, malformed JSON) keeps the Meet signal off. */
export function platformSpeakersEnabled(config: unknown): boolean {
  if (typeof config !== 'object' || config === null) return false;
  return (config as PlatformFeatures).features?.platformSpeakers === true;
}
