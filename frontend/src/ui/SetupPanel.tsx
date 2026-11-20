import { useId } from 'react';
import type { ConfigResponse, LanguageCode } from '@p01/shared';
import type { BrowserSupport } from '../audio/browser';
import type { SetupValues } from './settings';

export interface SetupPanelProps {
  config: ConfigResponse | null;
  configError: string | null;
  values: SetupValues;
  browser: BrowserSupport;
  busy: boolean;
  onChange: (values: SetupValues) => void;
  onStart: (values: SetupValues) => void;
  onRetryConfig: () => void;
}

/** Validation message for the current form values, or null when Start is allowed. */
export function validateSetup(values: SetupValues, browser: BrowserSupport): string | null {
  if (values.sourceLanguage === values.targetLanguage) return 'Choose two different languages.';
  const mic = values.mic && browser.canCaptureMic;
  const tab = values.tab && browser.canCaptureTab;
  if (!mic && !tab) return 'Turn on at least one audio source.';
  return null;
}

export function SetupPanel({
  config,
  configError,
  values,
  browser,
  busy,
  onChange,
  onStart,
  onRetryConfig,
}: SetupPanelProps) {
  const ids = { src: useId(), tgt: useId(), problem: useId() };
  const languages = config?.languages ?? [];
  const problem = validateSetup(values, browser);
  const set = (patch: Partial<SetupValues>) => onChange({ ...values, ...patch });
  const nameOf = (code: LanguageCode) => languages.find((l) => l.code === code)?.nativeName ?? code;

  if (configError) {
    return (
      <section className="panel" aria-labelledby="setup-title">
        <h1 id="setup-title">Start a meeting</h1>
        <div className="banner banner--error" role="alert">
          <div className="banner__text">
            <strong>Cannot reach the server</strong>
            <span>{configError}</span>
          </div>
          <button type="button" className="btn" onClick={onRetryConfig}>
            Try again
          </button>
        </div>
      </section>
    );
  }

  return (
    <section className="panel" aria-labelledby="setup-title">
      <h1 id="setup-title">Start a meeting</h1>
      <p className="muted">Pick the languages and where the audio comes from, then press Start.</p>

      <form
        className="setup-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!problem && config && !busy) onStart(values);
        }}
      >
        <div className="lang-row">
          <div className="field">
            <label htmlFor={ids.src}>I speak</label>
            <select
              id={ids.src}
              value={values.sourceLanguage}
              disabled={!config}
              onChange={(e) => set({ sourceLanguage: e.target.value as LanguageCode })}
            >
              {languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nativeName}
                  {l.nativeName !== l.englishName ? ` (${l.englishName})` : ''}
                </option>
              ))}
            </select>
          </div>
          <button
            type="button"
            className="btn btn--icon"
            aria-label="Swap languages"
            title="Swap languages"
            onClick={() => set({ sourceLanguage: values.targetLanguage, targetLanguage: values.sourceLanguage })}
          >
            ⇄
          </button>
          <div className="field">
            <label htmlFor={ids.tgt}>Translate into</label>
            <select
              id={ids.tgt}
              value={values.targetLanguage}
              disabled={!config}
              onChange={(e) => set({ targetLanguage: e.target.value as LanguageCode })}
            >
              {languages.map((l) => (
                <option key={l.code} value={l.code}>
                  {l.nativeName}
                  {l.nativeName !== l.englishName ? ` (${l.englishName})` : ''}
                </option>
              ))}
            </select>
          </div>
        </div>

        <label className="check">
          <input
            type="checkbox"
            checked={values.bidirectional}
            onChange={(e) => set({ bidirectional: e.target.checked })}
          />
          <span>
            Translate both ways
            <small className="muted">
              {' '}
              {nameOf(values.targetLanguage)} speech is translated back into {nameOf(values.sourceLanguage)}.
            </small>
          </span>
        </label>

        <fieldset className="sources">
          <legend>Audio sources</legend>
          <label className="check">
            <input
              type="checkbox"
              checked={values.mic && browser.canCaptureMic}
              disabled={!browser.canCaptureMic}
              onChange={(e) => set({ mic: e.target.checked })}
            />
            <span>
              Microphone
              <small className="muted"> Your own voice.</small>
            </span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              checked={values.tab && browser.canCaptureTab}
              disabled={!browser.canCaptureTab}
              onChange={(e) => set({ tab: e.target.checked })}
            />
            <span>
              Meeting tab audio
              <small className="muted"> Google Meet, Teams or Zoom in a Chrome/Edge tab.</small>
            </span>
          </label>

          {!browser.secureContext && (
            <p className="hint hint--warn">
              Audio capture needs a secure page (https:// or localhost). Open this app from localhost.
            </p>
          )}
          {!browser.canCaptureTab && (
            <p className="hint" id="browser-note">
              This browser can use the microphone only. For meeting tab audio, use Chrome or Edge on a computer.
            </p>
          )}
          {values.tab && browser.canCaptureTab && (
            <>
              <p className="hint">
                The browser will ask what to share: pick the <strong>Chrome tab</strong> with your meeting and tick{' '}
                <strong>“Also share tab audio”</strong>.
              </p>
              <p className="hint">🎧 Use headphones for best results, so the microphone does not pick up the meeting from your speakers.</p>
            </>
          )}
        </fieldset>

        {problem && (
          <p className="hint hint--warn" id={ids.problem} role="status">
            {problem}
          </p>
        )}

        <button
          type="submit"
          className="btn btn--primary btn--large"
          disabled={Boolean(problem) || !config || busy}
          aria-describedby={problem ? ids.problem : undefined}
        >
          {busy ? 'Starting…' : 'Start'}
        </button>
        {!config && <p className="muted">Loading server settings…</p>}
      </form>
    </section>
  );
}
