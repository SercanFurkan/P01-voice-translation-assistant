import { useEffect, useRef } from 'react';

export interface LeaveDialogProps {
  onConfirm(): void;
  onCancel(): void;
}

/** "End the meeting?" confirmation shown by the leave guard. */
export function LeaveDialog({ onConfirm, onCancel }: LeaveDialogProps) {
  const keepRef = useRef<HTMLButtonElement>(null);
  useEffect(() => keepRef.current?.focus(), []);

  return (
    <div
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="leave-title"
      aria-describedby="leave-body"
      onKeyDown={(event) => event.key === 'Escape' && onCancel()}
    >
      <h2 id="leave-title">End the meeting?</h2>
      <p id="leave-body">Leaving now stops listening. Your notes will still be written.</p>
      <button type="button" ref={keepRef} onClick={onCancel}>
        Keep meeting
      </button>
      <button type="button" onClick={onConfirm}>
        End meeting
      </button>
    </div>
  );
}
