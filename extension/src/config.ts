/** Backend origin (build-time, VITE_BACKEND_URL). Must also be in the manifest's host_permissions. */
export const BACKEND_URL: string = (import.meta.env?.VITE_BACKEND_URL as string | undefined) ?? 'http://127.0.0.1:8787';

export function wsUrl(base: string = BACKEND_URL): string {
  return base.replace(/^http/, 'ws').replace(/\/+$/, '') + '/ws';
}
