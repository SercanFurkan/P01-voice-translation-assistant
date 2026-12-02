import type { ElementType, HTMLAttributes } from 'react';
import './components.css';

export interface GlassPanelProps extends HTMLAttributes<HTMLElement> {
  /**
   * `strong`: frosted glass for cards and sheets (blur 20px).
   * `readable`: live transcript surface, near opaque (alpha 0.9) with a light blur (6px).
   */
  strength: 'strong' | 'readable';
  as?: ElementType;
}

export function GlassPanel({ strength, as: Tag = 'div', className, ...rest }: GlassPanelProps) {
  return <Tag {...rest} className={['mn-glass', className].filter(Boolean).join(' ')} data-strength={strength} />;
}
