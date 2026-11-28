import { ICON_BODIES, type IconName } from './icon-bodies';

export type { IconName };

export interface IconProps {
  name: IconName;
  /** Pixel size (square). */
  size?: number;
  /** Accessible name. Omit for decorative icons next to visible text. */
  label?: string;
  className?: string;
}

/** Inline SVG from the Lucide set. Colour follows `currentColor`. */
export function Icon({ name, size = 20, label, className }: IconProps) {
  return (
    <svg
      xmlns="http://www.w3.org/2000/svg"
      viewBox="0 0 24 24"
      width={size}
      height={size}
      className={className}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
      // Static trusted markup from icon-bodies.ts, never user input.
      dangerouslySetInnerHTML={{ __html: ICON_BODIES[name] }}
    />
  );
}
