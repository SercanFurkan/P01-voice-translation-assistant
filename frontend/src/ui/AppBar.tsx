import { useEffect, useState } from 'react';
import type { ServiceModes } from '@p01/shared';
import type { ConnectionState } from '../net/ws-client';
import { formatClock, type Phase } from '../state/session-store';
import { copy } from './copy';
import { Icon } from './Icon';
import { ServiceModeBadge } from './StatusBar';
import { ThemeSwitch } from './ThemeSwitch';
import type { ThemePreference } from './theme';

export interface AppBarProps {
  phase: Phase;
  connection: ConnectionState;
  startedAt: string | null;
  services: ServiceModes | null;
  theme: ThemePreference;
  onThemeChange: (value: ThemePreference) => void;
}

/** Milliseconds since `startedAt`, refreshed every second while `active`. */
function useElapsed(startedAt: string | null, active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [active]);
  const start = startedAt ? Date.parse(startedAt) : Number.NaN;
  return Number.isNaN(start) ? 0 : Math.max(0, now - start);
}

export function AppBar({ phase, connection, startedAt, services, theme, onThemeChange }: AppBarProps) {
  const running = phase === 'starting' || phase === 'live' || phase === 'ending';
  const elapsed = useElapsed(startedAt, phase === 'live' && connection === 'connected');
  const connected = connection === 'connected';

  let text: string = copy.live.indicator;
  let level: 'ok' | 'warn' | 'bad' = 'ok';
  if (phase === 'ending') {
    text = copy.live.endingIndicator;
    level = 'warn';
  } else if (connection === 'closed') {
    text = copy.live.connectionLost;
    level = 'bad';
  } else if (!connected) {
    text = copy.live.reconnectingIndicator;
    level = 'warn';
  }

  return (
    <header className="app-header">
      <div className="app-header__inner">
        <div className="brand">
          <span className="brand__mark"><Icon name="wave" /></span>
          <span className="brand__name" lang="en">{copy.app.name}</span>
        </div>
        {running && phase !== 'starting' && (
          <p className={`live-indicator live-indicator--${level}`}>
            <span className="live-dot" aria-hidden="true" />
            <span>{text}</span>
            {startedAt && connected && phase === 'live' && (
              <time className="live-indicator__clock" aria-label={copy.live.elapsed(formatClock(elapsed))}>
                {formatClock(elapsed)}
              </time>
            )}
          </p>
        )}
        <div className="app-header__controls">
          <ServiceModeBadge services={services} />
          <ThemeSwitch value={theme} onChange={onThemeChange} />
        </div>
      </div>
    </header>
  );
}
