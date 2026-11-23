import { useId, type ReactNode, type Ref } from 'react';
import type { ConfigResponse, LanguageCode } from '@p01/shared';
import type { BrowserSupport } from '../audio/browser';
import { copy } from './copy';
import { Icon, type IconName } from './Icon';
import { languageLabel } from './messages';
import { effectiveNotesChoice } from '../state/notes-language';
import { Segmented } from './Segmented';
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
  const loading = !config;
  const disabled = loading || busy;
  const set = (patch: Partial<SetupValues>) => onChange({ ...values, ...patch });
  const options = languages.map(({ code }) => <option key={code} value={code}>{languageLabel(code, languages)}</option>);
  const micOn = values.mic && browser.canCaptureMic;
  const tabOn = values.tab && browser.canCaptureTab;
  const notesChoice = effectiveNotesChoice(values.sourceLanguage, values.targetLanguage, values.notesLanguage);
  const sameLanguage = values.sourceLanguage === values.targetLanguage;

  return (
    <section className="setup" aria-labelledby="setup-title">
      <div className="setup__intro">
        <h1 id="setup-title" ref={headingRef} tabIndex={-1}>{copy.setup.title}</h1>
        <p className="setup__lead">{copy.setup.description}</p>
        <p className="setup__privacy"><Icon name="shield" />{copy.setup.privacy}</p>
        <ol className="setup__steps" aria-label={copy.setup.howTitle}>
          {copy.setup.steps.map((step, index) => (
            <li key={step}><span className="setup__step-number" aria-hidden="true">{index + 1}</span>{step}</li>
          ))}
        </ol>
      </div>

      <div className="card setup__panel">
        <h2>{copy.setup.settings}</h2>
        {notices}

        {configError !== null ? (
          <div className="empty-state" role="alert">
            <span className="empty-state__icon"><Icon name="plug" /></span>
            <h3 className="empty-state__title">{copy.setup.configErrorTitle}</h3>
            <p className="empty-state__hint">{copy.setup.configErrorBody}</p>
            <button type="button" className="btn" onClick={onRetryConfig}>{copy.actions.retry}</button>
          </div>
        ) : (
          <form
            className="setup-form"
            aria-busy={loading}
            onSubmit={(event) => {
              event.preventDefault();
              if (!problem && config && !busy) onStart(values);
            }}
          >
            <fieldset className="setup-group">
              <legend>{copy.setup.language}</legend>
              <div className={`lang-row${loading ? ' is-loading' : ''}`}>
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
                icon="swap"
                checked={values.bidirectional}
                disabled={disabled}
                onChange={(checked) => set({ bidirectional: checked })}
              />
              {!sameLanguage && (
                <div className="notes-language">
                  <span className="notes-language__label">{copy.notes.language}</span>
                  <Segmented
                    label={copy.notes.language}
                    value={notesChoice}
                    disabled={disabled}
                    block
                    onChange={(choice) => set({ notesLanguage: choice })}
                    options={[
                      { value: values.sourceLanguage, label: languageLabel(values.sourceLanguage, languages) },
                      { value: values.targetLanguage, label: languageLabel(values.targetLanguage, languages) },
                      { value: 'both', label: copy.notes.both },
                    ]}
                  />
                  <p className="hint">{copy.setup.notesLanguageHint}</p>
                </div>
              )}
            </fieldset>

            <fieldset className="setup-group setup-group--sources">
              <legend>{copy.setup.audio}</legend>
              <Toggle
                title={copy.setup.microphone}
                description={copy.setup.microphoneDescription}
                icon="microphone"
                checked={micOn}
                disabled={disabled || !browser.canCaptureMic}
                onChange={(checked) => set({ mic: checked })}
              />
              <Toggle
                title={copy.setup.meetingTab}
                description={copy.setup.meetingTabDescription}
                icon="tab"
                checked={tabOn}
                disabled={disabled || !browser.canCaptureTab}
                onChange={(checked) => set({ tab: checked })}
              />

              {!browser.secureContext ? (
                <p className="setup-hint setup-hint--warning"><Icon name="warning" />{copy.setup.secure}</p>
              ) : !browser.canCaptureTab ? (
                <p className="setup-hint"><Icon name="info" />{copy.setup.browser}</p>
              ) : null}
            </fieldset>

            {browser.secureContext && (micOn || tabOn) && (
              <div className="explainer">
                <p className="explainer__title">{copy.setup.permissionsTitle}</p>
                <ol className="explainer__steps">
                  {micOn && <li>{copy.setup.permissionMic}</li>}
                  {tabOn && <li>{copy.setup.permissionTab}</li>}
                </ol>
                {micOn && tabOn && (
                  <p className="explainer__note"><Icon name="headphones" />{copy.setup.headphones}</p>
                )}
                {micOn && !tabOn && (
                  <p className="explainer__note"><Icon name="lock" />{copy.setup.permissionLock}</p>
                )}
              </div>
            )}

            <div className="setup-form__footer">
              {problem && config && <p className="setup-problem" id={ids.problem} role="status">{problem}</p>}
              <button
                type="submit"
                className="btn btn--primary btn--large setup-form__start"
                disabled={Boolean(problem) || disabled}
                aria-describedby={problem && config ? ids.problem : undefined}
                aria-busy={busy}
              >
                {busy ? copy.setup.starting : copy.setup.start}
                {busy ? <span className="spinner" aria-hidden="true" /> : <Icon name="right" />}
              </button>
              {loading && <p className="hint" role="status">{copy.setup.loading}</p>}
            </div>
          </form>
        )}
      </div>
    </section>
  );
}
