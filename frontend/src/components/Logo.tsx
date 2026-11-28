import './components.css';

export interface LogoProps {
  size?: number;
  /** Show the "Minuvo" wordmark next to the mark. */
  wordmark?: boolean;
  className?: string;
}

/** Two overlapping rings: amber for the spoken language, jade for the translation. */
export function Logo({ size = 28, wordmark = true, className }: LogoProps) {
  return (
    <span className={['mn-logo', className].filter(Boolean).join(' ')}>
      <svg
        width={size}
        height={size}
        viewBox="0 0 32 32"
        fill="none"
        role={wordmark ? undefined : 'img'}
        aria-label={wordmark ? undefined : 'Minuvo'}
        aria-hidden={wordmark ? true : undefined}
        focusable="false"
      >
        <circle cx="12" cy="16" r="8.5" stroke="#e0914e" strokeWidth="3" />
        <circle cx="20" cy="16" r="8.5" stroke="#2cb69e" strokeWidth="3" />
      </svg>
      {wordmark ? <span>Minuvo</span> : null}
    </span>
  );
}
