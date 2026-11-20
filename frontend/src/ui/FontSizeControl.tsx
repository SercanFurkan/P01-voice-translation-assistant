import { copy } from './copy';
import { FONT_SIZES, type FontSize } from './settings';

export function FontSizeControl({ value, onChange }: { value: FontSize; onChange: (value: FontSize) => void }) {
  return (
    <div className="font-control" role="group" aria-label={copy.app.fontSize}>
      {FONT_SIZES.map((size) => (
        <button
          key={size.id}
          type="button"
          aria-pressed={value === size.id}
          className="btn btn--seg"
          title={copy.app.size(size.label)}
          aria-label={copy.app.size(size.label)}
          onClick={() => onChange(size.id)}
        >
          {size.label}
        </button>
      ))}
    </div>
  );
}
