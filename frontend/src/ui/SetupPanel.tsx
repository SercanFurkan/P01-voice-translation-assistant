import { useId, type ReactNode, type Ref } from 'react';
import type { ConfigResponse, LanguageCode } from '@p01/shared';
import type { BrowserSupport } from '../audio/browser';
import { copy } from './copy';
import { Icon, type IconName } from './Icon';
import { languageLabel } from './messages';
import type { SetupValues } from './settings';

export interface SetupPanelProps {
  config: ConfigResponse | null;
  configError: string | null;
  values: SetupValues;
  browser: BrowserSupport;
  busy: boolean;
  headingRef?: Ref<HTMLHeadingElement>;
  notices?: ReactNode;
  onChange: (values: SetupValues) => void;
  onStart: (values: SetupValues) => void;
  onRetryConfig: () => void;
}

export function validateSetup(values: SetupValues, browser: BrowserSupport): string | null {
  if (!browser.canCaptureMic && !browser.canCaptureTab) return copy.setup.audioUnavailable;
  if (values.sourceLanguage === values.targetLanguage) return copy.setup.differentLanguages;
  if (!(values.mic && browser.canCaptureMic) && !(values.tab && browser.canCaptureTab)) return copy.setup.audioRequired;
  return null;
}

function Toggle({ title, description, icon, checked, disabled, onChange }: {
  title: string;
  description: string;
  icon?: IconName;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  return (
    <label className={icon ? 'toggle toggle--source' : 'toggle'}>
      {icon && <span className="toggle__icon"><Icon name={icon} /></span>}
      <span className="toggle__copy">
        <span className="toggle__title" id={titleId}>{title}</span>
        <span className="toggle__description" id={descriptionId}>{description}</span>
      </span>
      <input
        className="visually-hidden"
        type="checkbox"
        checked={checked}
        disabled={disabled}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onChange={(event) => onChange(event.target.checked)}
      />
      <span className="toggle__switch" aria-hidden="true" />
    </label>
  );
}

export function SetupPanel({
  config,
  configError,
  values,
  browser,
  busy,
  headingRef,
  notices,
  onChange,
  onStart,
  onRetryConfig,
}: SetupPanelProps) {
  const ids = { src: useId(), tgt: useId(), problem: useId() };
  const languages = config?.languages ?? [];
  const problem = validateSetup(values, browser);
  const disabled = !config || busy;
  const set = (patch: Partial<SetupValues>) => onChange({ ...values, ...patch });
  const options = languages.map(({ code }) => <option key={code} value={code}>{languageLabel(code, languages)}</option>);

  return (
    <section className="setup" aria-labelledby="setup-title">
      <div className="setup__intro">
        <h1 id="setup-title" ref={headingRef} tabIndex={-1}>{copy.setup.title}</h1>
        <p className="setup__lead">{copy.setup.description}</p>
        <p className="setup__privacy"><Icon name="shield" />{copy.setup.privacy}</p>
      </div>

      <div className="panel setup__panel">
        <h2>{copy.setup.settings}</h2>
        {notices}

        {configError !== null ? (
          <div className="banner banner--error" role="alert">
            <Icon name="warning" />
            <div className="banner__text">
              <strong>{copy.setup.configErrorTitle}</strong>
              <span>{copy.setup.configErrorBody}</span>
            </div>
            <button type="button" className="btn" onClick={onRetryConfig}>{copy.actions.retry}</button>
          </div>
        ) : (
          <form
            className="setup-form"
            onSubmit={(event) => {
              event.preventDefault();
              if (!problem && config && !busy) onStart(values);
            }}
          >
            <fieldset className="setup-group">
              <legend>{copy.setup.language}</legend>
              <div className="lang-row">
                <div className="field">
                  <label htmlFor={ids.src}>{copy.setup.source}</label>
                  <select
                    id={ids.src}
                    value={values.sourceLanguage}
                    disabled={disabled}
                    onChange={(event) => set({ sourceLanguage: event.target.value as LanguageCode })}
                  >
                    {options}
                  </select>
                </div>
                <button
                  type="button"
                  className="btn btn--icon swap"
                  aria-label={copy.setup.swap}
                  title={copy.setup.swap}
                  disabled={disabled}
                  onClick={() => set({ sourceLanguage: values.targetLanguage, targetLanguage: values.sourceLanguage })}
                >
                  <Icon name="swap" />
                </button>
                <div className="field">
                  <label htmlFor={ids.tgt}>{copy.setup.target}</label>
                  <select
                    id={ids.tgt}
                    value={values.targetLanguage}
                    disabled={disabled}
                    onChange={(event) => set({ targetLanguage: event.target.value as LanguageCode })}
                  >
                    {options}
                  </select>
                </div>
              </div>
              <Toggle
                title={copy.setup.bidirectional}
                description={values.bidirectional ? copy.setup.backTranslation : copy.setup.forwardTranslation}
                checked={values.bidirectional}
                disabled={disabled}
                onChange={(checked) => set({ bidirectional: checked })}
              />
            </fieldset>

            <fieldset className="setup-group setup-group--sources">
              <legend>{copy.setup.audio}</legend>
              <Toggle
                title={copy.setup.microphone}
                description={copy.setup.microphoneDescription}
                icon="microphone"
                checked={values.mic && browser.canCaptureMic}
                disabled={disabled || !browser.canCaptureMic}
                onChange={(checked) => set({ mic: checked })}
              />
              <Toggle
                title={copy.setup.meetingTab}
                description={copy.setup.meetingTabDescription}
                icon="tab"
                checked={values.tab && browser.canCaptureTab}
                disabled={disabled || !browser.canCaptureTab}
                onChange={(checked) => set({ tab: checked })}
              />

              {!browser.secureContext ? (
                <p className="setup-hint setup-hint--warning"><Icon name="warning" />{copy.setup.secure}</p>
              ) : !browser.canCaptureTab ? (
                <p className="setup-hint"><Icon name="info" />{copy.setup.browser}</p>
              ) : values.tab && (
                <div className="setup-hint">
                  <Icon name="headphones" />
                  <div>
                    <p>{copy.setup.tabInstruction}</p>
                    <p>{copy.setup.headphones}</p>
                  </div>
                </div>
              )}
            </fieldset>

            <div className="setup-form__footer">
              {problem && config && <p className="setup-problem" id={ids.problem} role="status">{problem}</p>}
              <button
                type="submit"
                className="btn btn--primary btn--large setup-form__start"
                disabled={Boolean(problem) || disabled}
                aria-describedby={problem && config ? ids.problem : undefined}
              >
                {busy ? copy.setup.starting : copy.setup.start}
                {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="right" />}
              </button>
              {!config && <p className="hint" role="status">{copy.setup.loading}</p>}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
