import type { PanelRow } from './reducer';
import type { SpeakerView } from './speakers';

/**
 * One subtitle item: speaker (only when set), the original, the translation BELOW it (larger, emphasized).
 * `age` (0 = newest) only drives the fade of older lines in subtitle mode.
 */
export function TranscriptRow({ row, speaker, age }: { row: PanelRow; speaker: SpeakerView | null; age?: number }) {
  const t = row.translation;
  return (
    <div className={row.final ? 'row' : 'row partial'} {...(age !== undefined ? { 'data-age': Math.min(age, 5) } : {})}>
      {speaker && (
        <div className="spk" data-color={speaker.colorIndex}>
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
