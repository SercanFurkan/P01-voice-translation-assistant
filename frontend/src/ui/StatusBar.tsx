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

/** Services that are simulated, and how many services the session uses in total (live notes only when enabled). */
function mockSummary(services: ServiceModes | null): { names: string[]; total: number } {
  if (!services) return { names: [], total: 0 };
  const checks: [boolean, boolean, string][] = [
    [true, services.stt.mode === 'mock', copy.status.speech],
    [true, services.translator.mode === 'mock', copy.status.translation],
    [true, services.notes.mode === 'mock', copy.notes.title],
    [services.liveNotes.enabled, services.liveNotes.mode === 'mock', copy.notes.live],
  ];
  const used = checks.filter(([enabled]) => enabled);
  return { names: used.filter(([, mock]) => mock).map(([, , name]) => name), total: used.length };
}

export function mockServiceNames(services: ServiceModes | null): string[] {
  return mockSummary(services).names;
}

export function ServiceModeBadge({ services }: { services: ServiceModes | null }) {
  const { names: mocks, total } = mockSummary(services);
  if (mocks.length === 0) return null;
  const allMocks = mocks.length === total;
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

function Pill({ label, status, title, meta }: { label: string; status: Status; title?: string; meta?: string }) {
  const [level, text] = status;
  return (
    <li className={`pill pill--${level}`} title={title}>
      <span className="pill__dot" aria-hidden="true" />
      <span className="pill__label">{label}</span>
      <span className="visually-hidden">: </span>
      <span className="pill__text">{text}</span>
      {meta && <span className="pill__meta" aria-hidden="true">{meta}</span>}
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
          meta={pipelineMs != null ? `${secondsFormatter.format(pipelineMs / 1000)} sn` : undefined}
        />
      </ul>
    </div>
  );
}
