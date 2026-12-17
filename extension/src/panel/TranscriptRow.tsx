import type { PanelRow } from './reducer';
import type { SpeakerView } from './speakers';

/** One transcript row; `speaker` is shown only when set (the caller hides repeats for consecutive rows). */
export function TranscriptRow({ row, speaker }: { row: PanelRow; speaker: SpeakerView | null }) {
  return (
    <div className={row.final ? 'row' : 'row partial'}>
      {speaker && (
        <div className="spk">
          <span className={`spk-dot spk-${speaker.colorIndex}`} aria-hidden="true" />
          <span className="spk-name">{speaker.name}</span>
        </div>
      )}
      <div className="orig">{row.text}</div>
      {row.translation?.text && <div className="tr">{row.translation.text}</div>}
      {row.translation?.status === 'failed' && <div className="tr failed">Çeviri alınamadı</div>}
    </div>
  );
}
