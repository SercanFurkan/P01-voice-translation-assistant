import type { PanelRow } from './reducer';
import type { SpeakerView } from './speakers';

/** One transcript row: speaker (only when set), the original, the translation clearly under it. */
export function TranscriptRow({ row, speaker }: { row: PanelRow; speaker: SpeakerView | null }) {
  const t = row.translation;
  return (
    <div className={row.final ? 'row' : 'row partial'}>
      {speaker && (
        <div className="spk">
          <span className={`spk-dot spk-${speaker.colorIndex}`} aria-hidden="true" />
          <span className="spk-name">{speaker.name}</span>
        </div>
      )}
      <div className="orig">{row.text}</div>
      {t?.text && <div className={t.status === 'streaming' ? 'tr streaming' : 'tr'}>{t.text}</div>}
      {t?.status === 'pending' && !t.text && row.final && <div className="tr pending">Çeviriliyor…</div>}
      {t?.status === 'failed' && <div className="tr failed">Çeviri alınamadı</div>}
    </div>
  );
}
