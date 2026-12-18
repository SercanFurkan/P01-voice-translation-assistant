import { useEffect, useState } from 'react';
import { MIC_FLAG_KEY, type MicState } from '../messages';

/** Live microphone state of the extension origin (navigator.permissions); keeps the storage flag in sync. */
export function useMicPermission(): MicState | 'unknown' {
  const [state, setState] = useState<MicState | 'unknown'>('unknown');
  useEffect(() => {
    let status: PermissionStatus | null = null;
    let gone = false;
    const apply = (s: MicState) => {
      setState(s);
      if (s !== 'prompt') void chrome.storage.local.set({ [MIC_FLAG_KEY]: s === 'granted' });
    };
    navigator.permissions
      .query({ name: 'microphone' as PermissionName })
      .then((st) => {
        if (gone) return;
        status = st;
        apply(st.state);
        st.onchange = () => apply(st.state);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
      if (status) status.onchange = null;
    };
  }, []);
  return state;
}
