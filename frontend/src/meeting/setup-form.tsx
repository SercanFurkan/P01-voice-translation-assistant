import { useId, type ReactNode } from 'react';
import type { ConfigResponse, LanguageCode } from '@p01/shared';
import type { BrowserSupport } from '../audio/browser';
import { Button } from '../components/Button';
import { GlassPanel } from '../components/GlassPanel';
import { Icon, type IconName } from '../components/Icon';
import { copy } from '../copy/copy';
import { languageLabel } from '../copy/messages';
import { effectiveNotesChoice, type NotesLanguageChoice } from '../state/notes-language';
import type { SetupValues } from '../state/settings';
import './setup.css';

export interface SetupFormProps {
  config: ConfigResponse | null;
  configError: string | null;
  values: SetupValues;
  browser: BrowserSupport;
  /** A start is in progress. */
  busy: boolean;
  /** Engine notices (permission denied and so on) shown above the form. */
  notices?: ReactNode;
  onChange(values: SetupValues): void;
  onStart(values: SetupValues): void;
  onCancelStart(): void;
  onRetryConfig(): void;
}

/** The reason Start is unavailable, or null. Shown in plain words next to the button. */
export function validateSetup(values: SetupValues, browser: BrowserSupport): string | null {
  if (!browser.canCaptureMic && !browser.canCaptureTab) return copy.setup.audioUnavailable;
  if (values.sourceLanguage === values.targetLanguage) return copy.setup.differentLanguages;
  if (!(values.mic && browser.canCaptureMic) && !(values.tab && browser.canCaptureTab)) return copy.setup.audioRequired;
  return null;
}

function Toggle({
  title,
  description,
  icon,
  checked,
  disabled,
  onChange,
}: {
  title: string;
  description: string;
  icon: IconName;
  checked: boolean;
  disabled?: boolean;
  onChange(checked: boolean): void;
}) {
  const titleId = useId();
  const descriptionId = useId();
  return (
    <label className="sf-toggle" data-disabled={disabled ? 'true' : undefined}>
      <span className="sf-toggle__icon" aria-hidden="true">
        <Icon name={icon} size={20} />
      </span>
      <span className="sf-toggle__copy">
        <span className="sf-toggle__title" id={titleId}>
          {title}
        </span>
        <span className="sf-toggle__description" id={descriptionId}>
          {description}
        </span>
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
      <span className="sf-toggle__switch" aria-hidden="true" />
    </label>
  );
}

function LanguageSelect({
  label,
  value,
  options,
  disabled,
  onChange,
}: {
  label: string;
  value: LanguageCode;
  options: ReactNode;
  disabled: boolean;
  onChange(code: LanguageCode): void;
}) {
  const id = useId();
  return (
    <div className="mn-field sf-select">
      <label className="mn-field__label" htmlFor={id}>
        {label}
      </label>
      <div className="mn-field__control">
        <select
          id={id}
          className="mn-field__input sf-select__input"
          value={value}
          disabled={disabled}
          onChange={(event) => onChange(event.target.value as LanguageCode)}
        >
          {options}
        </select>
        <Icon name="chevron-down" size={18} className="sf-select__chevron" />
      </div>
    </div>
  );
}

export function SetupForm({
  config,
  configError,
  values,
  browser,
  busy,
  notices,
  onChange,
  onStart,
  onCancelStart,
  onRetryConfig,
}: SetupFormProps) {
  const problemId = useId();
  const notesGroupId = useId();
  const languages = config?.languages ?? [];
  const loading = !config;
  const disabled = loading || busy;
  const problem = validateSetup(values, browser);
  const set = (patch: Partial<SetupValues>) => onChange({ ...values, ...patch });
  const micOn = values.mic && browser.canCaptureMic;
  const tabOn = values.tab && browser.canCaptureTab;
  const sameLanguage = values.sourceLanguage === values.targetLanguage;
  const notesChoice = effectiveNotesChoice(values.sourceLanguage, values.targetLanguage, values.notesLanguage);
  const options = languages.map(({ code }) => (
    <option key={code} value={code}>
      {languageLabel(code, languages)}
    </option>
  ));
  const notesOptions: { value: Exclude<NotesLanguageChoice, null>; label: string }[] = [
    { value: values.sourceLanguage, label: languageLabel(values.sourceLanguage, languages) },
    { value: values.targetLanguage, label: languageLabel(values.targetLanguage, languages) },
    { value: 'both', label: copy.notes.both },
  ];

  return (
    <section className="setup" aria-labelledby="setup-title">
      <div className="setup__intro">
        <h1 id="setup-title" className="setup__title" tabIndex={-1}>
          {copy.setup.title}
        </h1>
        <p className="setup__lead">{copy.setup.description}</p>
        <p className="setup__privacy">
          <Icon name="info" size={18} />
          {copy.setup.privacy}
        </p>
        <ol className="setup__steps" aria-label={copy.setup.howTitle}>
          {copy.setup.steps.map((step, index) => (
            <li key={step}>
              <span className="setup__step-number" aria-hidden="true">
                {index + 1}
              </span>
              {step}
            </li>
          ))}
        </ol>
      </div>

      <GlassPanel strength="strong" className="setup__panel">
        <h2 className="setup__panel-title">{copy.setup.settings}</h2>
        {notices}

        {configError !== null ? (
          <div className="setup__error" role="alert">
            <Icon name="wifi-off" size={24} />
            <h3>{copy.setup.configErrorTitle}</h3>
            <p>{copy.setup.configErrorBody}</p>
            <Button variant="secondary" onClick={onRetryConfig}>
              {copy.actions.retry}
            </Button>
          </div>
        ) : (
          <form
            className="sf"
            aria-busy={loading}
            onSubmit={(event) => {
              event.preventDefault();
              if (!problem && config && !busy) onStart(values);
            }}
          >
            <fieldset className="sf-group" disabled={disabled}>
              <legend>{copy.setup.language}</legend>
              <div className="sf-languages" data-loading={loading ? 'true' : undefined}>
                <LanguageSelect
                  label={copy.setup.source}
                  value={values.sourceLanguage}
                  options={options}
                  disabled={disabled}
                  onChange={(code) => set({ sourceLanguage: code })}
                />
                <button
                  type="button"
                  className="sf-swap"
                  aria-label={copy.setup.swap}
                  title={copy.setup.swap}
                  disabled={disabled}
                  onClick={() => set({ sourceLanguage: values.targetLanguage, targetLanguage: values.sourceLanguage })}
                >
                  <Icon name="arrow-left-right" size={20} />
                </button>
                <LanguageSelect
                  label={copy.setup.target}
                  value={values.targetLanguage}
                  options={options}
                  disabled={disabled}
                  onChange={(code) => set({ targetLanguage: code })}
                />
              </div>
              <Toggle
                title={copy.setup.bidirectional}
                description={values.bidirectional ? copy.setup.backTranslation : copy.setup.forwardTranslation}
                icon="arrow-left-right"
                checked={values.bidirectional}
                disabled={disabled}
                onChange={(checked) => set({ bidirectional: checked })}
              />
              {!sameLanguage ? (
                <div className="sf-notes">
                  <span className="sf-notes__label" id={notesGroupId}>
                    {copy.notes.language}
                  </span>
                  <div className="sf-segmented" role="radiogroup" aria-labelledby={notesGroupId}>
                    {notesOptions.map((option) => (
                      <label key={option.value} className="sf-segmented__option">
                        <input
                          className="visually-hidden"
                          type="radio"
                          name="notes-language"
                          value={option.value}
                          checked={notesChoice === option.value}
                          disabled={disabled}
                          onChange={() => set({ notesLanguage: option.value })}
                        />
                        <span>{option.label}</span>
                      </label>
                    ))}
                  </div>
                  <p className="sf-hint">{copy.setup.notesLanguageHint}</p>
                </div>
              ) : null}
            </fieldset>

            <fieldset className="sf-group" disabled={disabled}>
              <legend>{copy.setup.audio}</legend>
              <Toggle
                title={copy.setup.microphone}
                description={copy.setup.microphoneDescription}
                icon="mic"
                checked={micOn}
                disabled={disabled || !browser.canCaptureMic}
                onChange={(checked) => set({ mic: checked })}
              />
              <Toggle
                title={copy.setup.meetingTab}
                description={copy.setup.meetingTabDescription}
                icon="app-window"
                checked={tabOn}
                disabled={disabled || !browser.canCaptureTab}
                onChange={(checked) => set({ tab: checked })}
              />
              {!browser.secureContext ? (
                <p className="sf-hint sf-hint--warning">
                  <Icon name="triangle-alert" size={18} />
                  {copy.setup.secure}
                </p>
              ) : !browser.canCaptureTab ? (
                <p className="sf-hint">
                  <Icon name="info" size={18} />
                  {copy.setup.browser}
                </p>
              ) : null}
            </fieldset>

            {browser.secureContext && (micOn || tabOn) ? (
              <div className="sf-explainer">
                <p className="sf-explainer__title">{copy.setup.permissionsTitle}</p>
                <ol className="sf-explainer__steps">
                  {micOn ? <li>{copy.setup.permissionMic}</li> : null}
                  {tabOn ? <li>{copy.setup.permissionTab}</li> : null}
                </ol>
                {micOn && tabOn ? (
                  <p className="sf-explainer__note">
                    <Icon name="headphones" size={18} />
                    {copy.setup.headphones}
                  </p>
                ) : null}
                {micOn && !tabOn ? <p className="sf-explainer__note">{copy.setup.permissionLock}</p> : null}
              </div>
            ) : null}

            <div className="sf-footer">
              {problem && config ? (
                <p className="sf-problem" id={problemId} role="status">
                  <Icon name="circle-alert" size={18} />
                  {problem}
                </p>
              ) : null}
              <div className="sf-footer__actions">
                <Button
                  type="submit"
                  variant="primary"
                  size="lg"
                  loading={busy}
                  disabled={Boolean(problem) || loading}
                  aria-describedby={problem && config ? problemId : undefined}
                >
                  {busy ? copy.setup.starting : copy.setup.start}
                  {busy ? null : <Icon name="arrow-right" size={20} />}
                </Button>
                {busy ? (
                  <Button variant="ghost" size="lg" onClick={onCancelStart}>
                    {copy.live.cancel}
                  </Button>
                ) : null}
              </div>
              {loading ? (
                <p className="sf-hint" role="status">
                  {copy.setup.loading}
                </p>
              ) : null}
            </div>
          </form>
        )}
      </GlassPanel>
    </section>
  );
}
