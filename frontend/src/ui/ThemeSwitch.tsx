import { useEffect, useId, useRef, useState } from 'react';
import { copy } from './copy';
import { Icon, type IconName } from './Icon';
import { Segmented } from './Segmented';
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
      onBlur={(event) => {
        if (open && !root.current?.contains(event.relatedTarget as Node | null)) setOpen(false);
      }}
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
          <Segmented
            label={copy.theme.label}
            value={value}
            onChange={onChange}
            options={THEME_PREFERENCES.map((option) => ({
              value: option,
              label: (
                <>
                  <Icon name={OPTION_ICON[option]} />
                  {copy.theme[option]}
                </>
              ),
            }))}
          />
        </div>
      )}
    </div>
  );
}
