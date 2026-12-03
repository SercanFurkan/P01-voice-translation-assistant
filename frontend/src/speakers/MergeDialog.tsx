import { useId, useState } from 'react';
import type { SpeakerId } from '@p01/shared';
import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';
import { copy } from '../copy/copy';
import type { ResolvedSpeaker } from './speaker-index';
import './speakers.css';

export interface MergeDialogProps {
  /** The speaker that goes away. */
  from: ResolvedSpeaker;
  /** Possible targets (every other speaker). */
  targets: readonly ResolvedSpeaker[];
  /** Resolves with an error text to show, or null when the merge went through. */
  onConfirm(into: SpeakerId): Promise<string | null>;
  onCancel(): void;
}

/** Choose the target and confirm. Merging cannot be undone, so the dialog says so and focus starts on "Keep separate". */
export function MergeDialog({ from, targets, onConfirm, onCancel }: MergeDialogProps) {
  const selectId = useId();
  const [into, setInto] = useState<SpeakerId>(targets[0]?.id ?? '');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const target = targets.find((speaker) => speaker.id === into) ?? targets[0];

  const confirm = async () => {
    if (!target || pending) return;
    setPending(true);
    setError(null);
    const failure = await onConfirm(target.id);
    setPending(false);
    if (failure) setError(failure);
  };

  return (
    <Dialog open role="alertdialog" title={copy.speakers.mergeTitle} onCancel={pending ? () => undefined : onCancel}>
      <div className="spkmerge">
        <div className="mn-field">
          <label className="mn-field__label" htmlFor={selectId}>
            {copy.speakers.mergeInto}
          </label>
          <select
            id={selectId}
            className="spkmerge__select"
            value={target?.id ?? ''}
            disabled={pending}
            onChange={(event) => setInto(event.target.value)}
          >
            {targets.map((speaker) => (
              <option key={speaker.id} value={speaker.id}>
                {speaker.name}
              </option>
            ))}
          </select>
        </div>
        {target ? <p>{copy.speakers.mergeBody(from.name, target.name)}</p> : null}
        <p className="spkmerge__warning">{copy.speakers.mergePermanent}</p>
        {error ? (
          <p className="spkedit__error" role="alert">
            {error}
          </p>
        ) : null}
        <div className="spkmerge__actions">
          <Button variant="secondary" data-autofocus onClick={onCancel} disabled={pending}>
            {copy.speakers.mergeCancel}
          </Button>
          <Button variant="primary" onClick={() => void confirm()} loading={pending}>
            {pending ? copy.speakers.merging : copy.speakers.mergeConfirm}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}
