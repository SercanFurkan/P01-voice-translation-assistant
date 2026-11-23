import { copy } from './copy';
import { Icon } from './Icon';

export interface PreparingSheetProps {
  /** True while the browser permission prompts are open; false once audio is ready and the server is being reached. */
  awaitingAudio: boolean;
  /** The meeting tab was requested, so the share dialog explanation is useful. */
  tabRequested: boolean;
}

/** Sheet shown instead of the transcript while the session starts. Steps reflect real signals only. */
export function PreparingSheet({ awaitingAudio, tabRequested }: PreparingSheetProps) {
  return (
    <div className="sheet preparing">
      <h2 className="preparing__title">{copy.live.preparing}</h2>
      <ol className="preparing__steps">
        <li className={awaitingAudio ? 'is-current' : 'is-done'} aria-current={awaitingAudio ? 'step' : undefined}>
          <span className="preparing__mark" aria-hidden="true">
            {awaitingAudio ? <span className="spinner" /> : <Icon name="check" />}
          </span>
          <span>
            <strong>{awaitingAudio ? copy.live.requesting : copy.live.audioReady}</strong>
            {awaitingAudio && <span className="hint">{copy.live.permissionHint}</span>}
          </span>
        </li>
        <li className={awaitingAudio ? 'is-upcoming' : 'is-current'} aria-current={awaitingAudio ? undefined : 'step'}>
          <span className="preparing__mark" aria-hidden="true">
            {awaitingAudio ? <span className="preparing__dot" /> : <span className="spinner" />}
          </span>
          <span><strong>{copy.live.connecting}</strong></span>
        </li>
      </ol>
      {tabRequested && awaitingAudio && <p className="setup-hint"><Icon name="info" />{copy.setup.tabInstruction}</p>}
    </div>
  );
}
