import type { ServiceHealth, ServiceModes, SttConnectionStatus } from '@p01/shared';
import { StatusChip, type StatusChipProps } from '../../components/StatusChip';
import { copy } from '../../copy/copy';
import type { ConnectionState } from '../../net/ws-client';

type Tone = NonNullable<StatusChipProps['tone']>;
type Status = [Tone, string];

export interface StatusBarProps {
  connection: ConnectionState;
  stt: SttConnectionStatus | null;
  translation: ServiceHealth | null;
  /** Last speech to translation time reported by the server. */
  pipelineMs?: number | null;
  services?: ServiceModes | null;
}

const CONNECTION: Record<ConnectionState, Status> = {
  idle: ['neutral', copy.status.connectionIdle],
  connecting: ['warning', copy.status.connecting],
  connected: ['live', copy.status.connected],
  reconnecting: ['warning', copy.status.reconnecting],
  closed: ['error', copy.status.disconnected],
};
const STT: Record<SttConnectionStatus, Status> = {
  connecting: ['warning', copy.status.speechStarting],
  connected: ['live', copy.status.listening],
  reconnecting: ['warning', copy.status.reconnecting],
  down: ['error', copy.status.unavailable],
};
const TRANSLATION: Record<ServiceHealth, Status> = {
  ok: ['live', copy.status.available],
  degraded: ['warning', copy.status.slow],
  down: ['error', copy.status.unavailable],
};
const WAITING: Status = ['neutral', copy.status.waiting];

/** Which services are simulated, out of the ones this session uses. */
function mockSummary(services: ServiceModes | null | undefined): { names: string[]; total: number } {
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

/** "Demo mode" when everything is simulated, "Mixed mode" when only some services are. */
export function ServiceModeChip({ services }: { services: ServiceModes | null | undefined }) {
  const { names, total } = mockSummary(services);
  if (names.length === 0) return null;
  const all = names.length === total;
  const explain = (all ? copy.status.mockExplanation : copy.status.mixedExplanation)(names.join(', '));
  return (
    <li title={explain}>
      <StatusChip tone="warning">
        {all ? copy.status.mock : copy.status.mixed}
        <span className="visually-hidden">. {explain}</span>
      </StatusChip>
    </li>
  );
}

function Item({ label, status, title, meta }: { label: string; status: Status; title?: string; meta?: string }) {
  const [tone, text] = status;
  return (
    <li title={title}>
      <StatusChip tone={tone}>
        <span className="status-label">{label}</span>
        <span className="visually-hidden">: </span>
        <span>{text}</span>
        {meta ? <span className="status-meta">{meta}</span> : null}
      </StatusChip>
    </li>
  );
}

const seconds = (ms: number) => (ms / 1000).toFixed(1);

/** Quiet status chips: connection, speech recognition, translation (with the last delay). */
export function StatusBar({ connection, stt, translation, pipelineMs, services }: StatusBarProps) {
  const connectionStatus = CONNECTION[connection];
  return (
    <div className="status">
      <p className="visually-hidden" role="status">
        {copy.status.connection} {connectionStatus[1]}
      </p>
      <ul className="status__list" aria-label={copy.status.label}>
        <Item label={copy.status.connection} status={connectionStatus} />
        <Item label={copy.status.speech} status={stt ? STT[stt] : WAITING} />
        <Item
          label={copy.status.translation}
          status={translation ? TRANSLATION[translation] : WAITING}
          title={pipelineMs != null ? copy.status.latency(seconds(pipelineMs)) : undefined}
          meta={pipelineMs != null ? `${seconds(pipelineMs)} s` : undefined}
        />
        <ServiceModeChip services={services} />
      </ul>
    </div>
  );
}
