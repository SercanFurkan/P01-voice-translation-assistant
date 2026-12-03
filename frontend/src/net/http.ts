/**
 * The one fetch every REST call goes through. A 401 from any endpoint except the credential
 * endpoints themselves means the login session is gone: listeners (AuthProvider) are told once
 * per response, so the app can send the user to /login?next=<current route> in one place.
 */
type UnauthorizedListener = () => void;

const listeners = new Set<UnauthorizedListener>();

export function onUnauthorized(listener: UnauthorizedListener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function reportUnauthorized(): void {
  for (const listener of [...listeners]) listener();
}

/**
 * /api/auth/* answers 401 as part of normal use (wrong password, "am I logged in?"), so those
 * calls handle it themselves.
 */
function isCredentialEndpoint(input: string): boolean {
  const path = input.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]+/i, '').split(/[?#]/)[0] ?? '';
  return path.startsWith('/api/auth/');
}

export async function apiFetch(input: string, init?: RequestInit): Promise<Response> {
  const response = await fetch(input, init);
  if (response.status === 401 && !isCredentialEndpoint(input)) reportUnauthorized();
  return response;
}
