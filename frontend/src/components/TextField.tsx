import { useId, type HTMLInputTypeAttribute, type InputHTMLAttributes, type ReactNode, type Ref } from 'react';
import './components.css';
import { Icon } from './Icon';

export interface TextFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'type' | 'autoComplete'> {
  label: string;
  type: HTMLInputTypeAttribute;
  autoComplete: string;
  /** Inline error. Announced to assistive tech and linked with aria-describedby. */
  error?: string;
  hint?: string;
  /** Control placed inside the field on the right, such as a show/hide password button. */
  trailing?: ReactNode;
  ref?: Ref<HTMLInputElement>;
}

export function TextField({ label, error, hint, trailing, id, className, ref, ...input }: TextFieldProps) {
  const generated = useId();
  const inputId = id ?? `field-${generated}`;
  const hintId = hint ? `${inputId}-hint` : undefined;
  const errorId = error ? `${inputId}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(' ') || undefined;

  return (
    <div className={['mn-field', className].filter(Boolean).join(' ')}>
      <label className="mn-field__label" htmlFor={inputId}>
        {label}
      </label>
      <div className="mn-field__control">
        <input
          {...input}
          ref={ref}
          id={inputId}
          className="mn-field__input"
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy}
        />
        {trailing ? <span className="mn-field__trailing">{trailing}</span> : null}
      </div>
      {hint ? (
        <p id={hintId} className="mn-field__hint">
          {hint}
        </p>
      ) : null}
      {error ? (
        <p id={errorId} className="mn-field__error" role="alert">
          <Icon name="circle-alert" size={16} />
          {error}
        </p>
      ) : null}
    </div>
  );
}
