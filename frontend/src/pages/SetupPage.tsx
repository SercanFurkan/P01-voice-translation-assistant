import { useEffect, useRef, useState } from 'react';
import { Notices } from '../meeting/live/Notices';
import { useMeetingContext, useMeetingServices } from '../meeting/meeting-context';
import { SetupForm } from '../meeting/setup-form';
import { loadSettings, saveSettings, type SetupValues } from '../state/settings';

const FALLBACK: SetupValues = {
  sourceLanguage: 'tr',
  targetLanguage: 'en',
  bidirectional: true,
  mic: true,
  tab: false,
  notesLanguage: null,
};

export default function SetupPage() {
  const meeting = useMeetingContext();
  const { browser } = useMeetingServices();
  const { config, state } = meeting;
  const stored = useRef(loadSettings().setup);
  const [values, setValues] = useState<SetupValues>(stored.current ?? FALLBACK);
  const appliedDefaults = useRef(stored.current !== null);

  // First visit: take the server's defaults once they arrive (Turkish and English unless told otherwise).
  useEffect(() => {
    if (!config || appliedDefaults.current) return;
    appliedDefaults.current = true;
    setValues((current) => ({
      ...current,
      sourceLanguage: config.defaults.sourceLanguage,
      targetLanguage: config.defaults.targetLanguage,
      bidirectional: config.defaults.bidirectional,
    }));
  }, [config]);

  // Arriving from a finished meeting: begin with a clean slate (no old notices or transcript).
  const { phase } = state;
  const { newSession } = meeting;
  useEffect(() => {
    if (phase === 'ended' || phase === 'failed') newSession();
  }, [phase, newSession]);

  const busy = meeting.starting || phase === 'starting';

  const start = (next: SetupValues) => {
    setValues(next);
    saveSettings({ setup: next });
    void meeting.start(next);
  };

  return (
    <SetupForm
      config={config}
      configError={meeting.configError}
      values={values}
      browser={browser}
      busy={busy}
      notices={
        <Notices
          notices={state.notices}
          onDismiss={meeting.dismiss}
          onAction={{
            retry: () => start(values),
            'tab-only': browser.canCaptureTab ? () => start({ ...values, mic: false, tab: true }) : undefined,
            'new-session': meeting.newSession,
            reload: () => window.location.reload(),
          }}
        />
      }
      onChange={setValues}
      onStart={start}
      onCancelStart={meeting.stop}
      onRetryConfig={meeting.reloadConfig}
    />
  );
}
