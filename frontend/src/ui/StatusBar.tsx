import type { ServiceHealth, ServiceModes, SttConnectionStatus } from '@p01/shared';
import type { ConnectionState } from '../net/ws-client';
import { copy } from './copy';

type Level = 'ok' | 'warn' | 'bad' | 'idle';
type Status = [Level, string];

export interface StatusBarProps {
  connection: ConnectionState;
  stt: SttConnectionStatus | null;
  translation: ServiceHealth | null;
  pipelineMs?: number | null;
}

const CONNECTION: Record<ConnectionState, Status> = {
  idle: ['idle', copy.status.connectionIdle],
  connecting: ['warn', copy.status.connecting],
  connected: ['ok', copy.status.connected],
  reconnecting: ['warn', copy.status.reconnecting],
  closed: ['bad', copy.status.disconnected],
};
const STT: Record<SttConnectionStatus, Status> = {
  connecting: ['warn', copy.status.speechStarting],
  connected: ['ok', copy.status.listening],
  reconnecting: ['warn', copy.status.reconnecting],
  down: ['bad', copy.status.unavailable],
};
const TRANSLATION: Record<ServiceHealth, Status> = {
  ok: ['ok', copy.status.available],
  degraded: ['warn', copy.status.slow],
  down: ['bad', copy.status.unavailable],
};

const WAITING: Status = ['idle', copy.status.waiting];

export function mockServiceNames(services: ServiceModes | null): string[] {
  if (!services) return [];
  const names: string[] = [];
  if (services.stt.mode === 'mock') names.push(copy.status.speech);
  if (services.translator.mode === 'mock') names.push(copy.status.translation);
  if (services.summarizer.mode === 'mock') names.push(copy.summary.title);
  return names;
}

export function ServiceModeBadge({ services }: { services: ServiceModes | null }) {
  const mocks = mockServiceNames(services);
  if (mocks.length === 0) return null;
  const allMocks = mocks.length === 3;
  const explanation = allMocks ? copy.status.mockExplanation : copy.status.mixedExplanation;
  const label = allMocks ? copy.status.mock : copy.status.mixed;
  const description = explanation(mocks.join(', '));
  return (
    <span className="badge badge--mock" title={description}>
      <span className="pill__dot" aria-hidden="true" />
      {label}<span className="visually-hidden">. {description}</span>
    </span>
  );
}

function Pill({ label, status, title }: { label: string; status: Status; title?: string }) {
  const [level, text] = status;
  return (
    <li className={`pill pill--${level}`} title={title}>
      <span className="pill__dot" aria-hidden="true" />
      <span className="pill__label">{label}</span>
      <span className="visually-hidden">: </span>
      <span className="pill__text">{text}</span>
    </li>
  );
}

const secondsFormatter = new Intl.NumberFormat('tr', { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export function StatusBar({ connection, stt, translation, pipelineMs }: StatusBarProps) {
  const connectionStatus = CONNECTION[connection];
  return (
    <div className="session-status">
      <p className="visually-hidden" role="status">{copy.status.connection} {connectionStatus[1]}</p>
      <ul className="status-bar" aria-label={copy.status.label}>
        <Pill label={copy.status.connection} status={connectionStatus} />
        <Pill label={copy.status.speech} status={stt ? STT[stt] : WAITING} />
        <Pill
          label={copy.status.translation}
          status={translation ? TRANSLATION[translation] : WAITING}
          title={pipelineMs != null ? copy.status.latency(secondsFormatter.format(pipelineMs / 1000)) : undefined}
        />
      </ul>
    </div>
  );
}
