import type { ServiceHealth, ServiceModes, SttConnectionStatus } from '@p01/shared';
import type { ConnectionState } from '../net/ws-client';

export type Level = 'ok' | 'warn' | 'bad' | 'idle';

export interface StatusBarProps {
  connection: ConnectionState;
  stt: SttConnectionStatus | null;
  translation: ServiceHealth | null;
  services: ServiceModes | null;
  /** Last measured end-of-speech → translation time, shown as a tooltip. */
  pipelineMs?: number | null;
}

const CONNECTION: Record<ConnectionState, [Level, string]> = {
  idle: ['idle', 'Not connected'],
  connecting: ['warn', 'Connecting…'],
  connected: ['ok', 'Connected'],
  reconnecting: ['warn', 'Reconnecting…'],
  closed: ['bad', 'Disconnected'],
};
const STT: Record<SttConnectionStatus, [Level, string]> = {
  connecting: ['warn', 'Starting…'],
  connected: ['ok', 'Listening'],
  reconnecting: ['warn', 'Reconnecting…'],
  down: ['bad', 'Down'],
};
const TRANSLATION: Record<ServiceHealth, [Level, string]> = {
  ok: ['ok', 'OK'],
  degraded: ['warn', 'Slow'],
  down: ['bad', 'Down'],
};

export function mockServiceNames(services: ServiceModes | null): string[] {
  if (!services) return [];
  const names: string[] = [];
  if (services.stt.mode === 'mock') names.push('speech recognition');
  if (services.translator.mode === 'mock') names.push('translation');
  if (services.summarizer.mode === 'mock') names.push('summary');
  return names;
}

function Pill({ label, level, text, title }: { label: string; level: Level; text: string; title?: string }) {
  return (
    <li className={`pill pill--${level}`} title={title}>
      <span className="pill__dot" aria-hidden="true" />
      <span className="pill__label">{label}:</span> <span className="pill__text">{text}</span>
    </li>
  );
}

export function StatusBar({ connection, stt, translation, services, pipelineMs }: StatusBarProps) {
  const [cLevel, cText] = CONNECTION[connection];
  const [sLevel, sText] = stt ? STT[stt] : (['idle', '—'] as [Level, string]);
  const [tLevel, tText] = translation ? TRANSLATION[translation] : (['idle', '—'] as [Level, string]);
  const mocks = mockServiceNames(services);
  return (
    <ul className="status-bar" aria-label="Status">
      <Pill label="Connection" level={cLevel} text={cText} />
      <Pill label="Speech" level={sLevel} text={sText} />
      <Pill
        label="Translation"
        level={tLevel}
        text={tText}
        title={pipelineMs != null ? `Last line: ${(pipelineMs / 1000).toFixed(1)} s from speech to translation` : undefined}
      />
      {mocks.length > 0 && (
        <li className="badge badge--mock" title={`Simulated: ${mocks.join(', ')}. No real API is used.`}>
          MOCK
        </li>
      )}
    </ul>
  );
}
