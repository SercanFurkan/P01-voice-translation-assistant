import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

/** Subsets and weights embedded in the PDF HTML (OFL fonts from @fontsource, ARCHITECTURE §13.6). */
const FACES = [
  { pkg: '@fontsource/noto-sans', family: 'Noto Sans', subsets: ['latin', 'latin-ext', 'cyrillic'] },
  { pkg: '@fontsource/noto-naskh-arabic', family: 'Noto Naskh Arabic', subsets: ['arabic'] },
] as const;
const WEIGHTS = [400, 700] as const;

const require = createRequire(import.meta.url);
let cached: string | null = null;

/** `@font-face` rules with the font files inlined as base64 `data:` URIs. Read from disk once, then cached. */
export function loadFontCss(): string {
  if (cached !== null) return cached;
  const rules: string[] = [];
  for (const face of FACES) {
    const root = dirname(require.resolve(`${face.pkg}/package.json`));
    const ranges = JSON.parse(readFileSync(join(root, 'unicode.json'), 'utf8')) as Record<string, string>;
    for (const subset of face.subsets) {
      for (const weight of WEIGHTS) {
        const data = readFileSync(join(root, 'files', `${face.pkg.split('/')[1]}-${subset}-${weight}-normal.woff2`)).toString('base64');
        const range = ranges[subset] ? `unicode-range:${ranges[subset]};` : '';
        rules.push(
          `@font-face{font-family:'${face.family}';font-style:normal;font-weight:${weight};${range}src:url(data:font/woff2;base64,${data}) format('woff2');}`,
        );
      }
    }
  }
  cached = rules.join('\n') + '\n';
  return cached;
}
