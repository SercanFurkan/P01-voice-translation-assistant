import { useId } from 'react';
import type { LanguageCode } from '@p01/shared';
import { copy } from '../../copy/copy';
import type { NotesView } from '../../state/notes';
import './ended.css';

export interface NotesLanguageOption {
  code: LanguageCode;
  label: string;
}

export interface NotesLanguageSwitchProps {
  options: readonly NotesLanguageOption[];
  value: NotesView;
  onChange(view: NotesView): void;
}

/** Pick which language of the notes to read: one of the meeting languages, or both side by side. */
export function NotesLanguageSwitch({ options, value, onChange }: NotesLanguageSwitchProps) {
  const labelId = useId();
  const name = useId();
  if (options.length < 2) return null;
  const all: { value: NotesView; label: string }[] = [
    ...options.map((option) => ({ value: option.code as NotesView, label: option.label })),
    { value: 'both', label: copy.notes.both },
  ];
  return (
    <div className="nls">
      <span id={labelId} className="nls__label">
        {copy.notes.language}
      </span>
      <div className="nls__group" role="radiogroup" aria-labelledby={labelId}>
        {all.map((option) => (
          <label key={option.value} className="nls__option">
            <input
              className="visually-hidden"
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
            />
            <span>{option.label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}
