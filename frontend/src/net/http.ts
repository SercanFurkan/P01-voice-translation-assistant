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

/**
 * Bumped on every successful login/signup. A 401 whose request started before the bump belongs to
 * the old session and must not log the new one out.
 */
let authEpoch = 0;

export function bumpAuthEpoch(): void {
  authEpoch += 1;
}

export function currentAuthEpoch(): number {
  return authEpoch;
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
  const epoch = authEpoch;
  const response = await fetch(input, init);
  if (response.status === 401 && !isCredentialEndpoint(input) && epoch === authEpoch) reportUnauthorized();
  return response;
}

/** The backend's `error.code` from a JSON error body, or undefined when there is none. */
export async function readErrorCode(response: Response): Promise<string | undefined> {
  try {
    const data = (await response.json()) as { error?: { code?: unknown } };
    return typeof data.error?.code === 'string' ? data.error.code : undefined;
  } catch {
    return undefined;
  }
}

/** Seconds from a Retry-After header, or undefined when missing or not a positive number. */
export function retryAfterSec(response: Response): number | undefined {
  const wait = Number(response.headers.get('retry-after'));
  return Number.isFinite(wait) && wait > 0 ? wait : undefined;
}
