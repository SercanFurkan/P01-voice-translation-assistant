import { useEffect, useId, useRef, useState } from 'react';
import { copy } from './copy';
import { Icon, type IconName } from './Icon';
import { THEME_PREFERENCES, type ThemePreference } from './theme';

const OPTION_ICON: Record<ThemePreference, IconName> = { system: 'monitor', light: 'sun', dark: 'moon' };

export interface ThemeSwitchProps {
  value: ThemePreference;
  onChange: (value: ThemePreference) => void;
}

/** App bar button that opens a small popover with the System / Light / Dark choice. */
export function ThemeSwitch({ value, onChange }: ThemeSwitchProps) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const name = useId();
  const popoverId = useId();

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (root.current && !root.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [open]);

  return (
    <div
      className="theme-switch"
      ref={root}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && open) {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="btn btn--ghost btn--icon"
        aria-label={copy.theme.label}
        title={copy.theme.label}
        aria-expanded={open}
        aria-controls={open ? popoverId : undefined}
        onClick={() => setOpen((previous) => !previous)}
      >
        <Icon name="theme" />
      </button>
      {open && (
        <div className="theme-switch__popover" id={popoverId}>
          <div className="segmented" role="radiogroup" aria-label={copy.theme.label}>
            {THEME_PREFERENCES.map((option) => (
              <label key={option} className="segmented__option">
                <input
                  type="radio"
                  name={name}
                  value={option}
                  checked={value === option}
                  onChange={() => onChange(option)}
                />
                <span className="segmented__label">
                  <Icon name={OPTION_ICON[option]} />
                  {copy.theme[option]}
                </span>
              </label>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
