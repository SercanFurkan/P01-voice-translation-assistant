/** The Minuvo mark: two overlapping rings, amber for the spoken language and jade for the translation (same as the web app). */
export function Logo({ size = 24 }: { size?: number }) {
  return (
    <span className="logo">
      <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true" focusable="false">
        <circle cx="12" cy="16" r="8.5" stroke="#c9772e" strokeWidth="3" />
        <circle cx="20" cy="16" r="8.5" stroke="#147d6c" strokeWidth="3" />
      </svg>
      <span>Minuvo</span>
    </span>
  );
}
