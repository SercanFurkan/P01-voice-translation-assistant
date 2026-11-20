import { FONT_SIZES, type FontSize } from './settings';

export function FontSizeControl({ value, onChange }: { value: FontSize; onChange: (v: FontSize) => void }) {
  return (
    <div className="font-control" role="group" aria-label="Subtitle text size">
      {FONT_SIZES.map((f) => (
        <button
          key={f.id}
          type="button"
          aria-pressed={value === f.id}
          className={`btn btn--seg${value === f.id ? ' is-active' : ''}`}
          title={`Text size ${f.label}`}
          aria-label={`Text size ${f.label}`}
          onClick={() => onChange(f.id)}
        >
          {f.label}
        </button>
      ))}
    </div>
  );
}
