import type { MicState } from '../messages';

export type MicResult =
  /** The grant is in place (the offscreen document shares it). */
  | 'granted'
  /** The user (or a policy) said no. */
  | 'denied'
  /** The prompt could not be shown or was dismissed without a decision: use the popup window instead. */
  | 'blocked';

export interface MicDeps {
  getUserMedia(constraints: { audio: boolean }): Promise<{ getTracks(): Array<{ stop(): void }> }>;
  /** Current permission state, or null when the Permissions API cannot answer. */
  queryState(): Promise<MicState | null>;
}

/** Ask for the microphone from an extension page (side panel or popup). Never throws. */
export async function requestMicrophone(deps: MicDeps): Promise<MicResult> {
  try {
    const stream = await deps.getUserMedia({ audio: true });
    for (const t of stream.getTracks()) t.stop();
    return 'granted';
  } catch (err) {
    const name = err instanceof Error ? err.name : '';
    if (name === 'NotFoundError' || name === 'NotReadableError') return 'denied'; // no usable device: tab audio only
    const state = await deps.queryState().catch(() => null);
    // A real "Block" click leaves the state at 'denied'. 'prompt' after a rejection means nobody decided.
    return state === 'denied' ? 'denied' : 'blocked';
  }
}

export function browserMicDeps(): MicDeps {
  return {
    getUserMedia: (c) => navigator.mediaDevices.getUserMedia(c),
    queryState: () => queryMicState(),
  };
}

export async function queryMicState(): Promise<MicState | null> {
  try {
    const s = await navigator.permissions.query({ name: 'microphone' as PermissionName });
    return s.state;
  } catch {
    return null;
  }
}
