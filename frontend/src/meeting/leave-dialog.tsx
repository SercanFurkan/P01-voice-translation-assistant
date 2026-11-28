import { Button } from '../components/Button';
import { Dialog } from '../components/Dialog';

export interface LeaveDialogProps {
  onConfirm(): void;
  onCancel(): void;
}

/** "End the meeting?" confirmation shown by the leave guard. Focus starts on the safe choice. */
export function LeaveDialog({ onConfirm, onCancel }: LeaveDialogProps) {
  return (
    <Dialog open role="alertdialog" title="End the meeting?" onCancel={onCancel}>
      <p>Leaving now stops listening. Your notes will still be written.</p>
      <div style={{ display: 'flex', gap: 'var(--space-3)', justifyContent: 'flex-end', flexWrap: 'wrap' }}>
        <Button variant="secondary" data-autofocus onClick={onCancel}>
          Keep meeting
        </Button>
        <Button variant="primary" onClick={onConfirm}>
          End meeting
        </Button>
      </div>
    </Dialog>
  );
}
