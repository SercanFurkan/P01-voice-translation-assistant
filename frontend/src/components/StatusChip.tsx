import type { ReactNode } from 'react';
import './components.css';

export interface StatusChipProps {
  /** `live` = healthy and active, `warning` = degraded, `error` = broken. Never the only signal: keep the text. */
  tone?: 'neutral' | 'live' | 'warning' | 'error';
  children: ReactNode;
}

export function StatusChip({ tone = 'neutral', children }: StatusChipProps) {
  return (
    <span className="mn-chip" data-tone={tone}>
      <span className="mn-chip__dot" aria-hidden="true" />
      {children}
    </span>
  );
}
