import { useId, type ReactNode } from 'react';

export interface SegmentedOption<T extends string> {
  value: T;
  label: ReactNode;
}

export interface SegmentedProps<T extends string> {
  label: string;
  value: T;
  options: readonly SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Stretch the options over the full width (mobile layouts). */
  block?: boolean;
}

/** Pill-shaped radio group. Native radios give arrow-key navigation and screen-reader semantics for free. */
export function Segmented<T extends string>({ label, value, options, onChange, disabled, block }: SegmentedProps<T>) {
  const name = useId();
  return (
    <div className={`segmented${block ? ' segmented--block' : ''}`} role="radiogroup" aria-label={label}>
      {options.map((option) => (
        <label key={option.value} className="segmented__option">
          <input
            type="radio"
            name={name}
            value={option.value}
            checked={value === option.value}
            disabled={disabled}
            onChange={() => onChange(option.value)}
          />
          <span className="segmented__label">{option.label}</span>
        </label>
      ))}
    </div>
  );
}
