import { existsSync } from 'node:fs';

/** Common install locations, tried after PDF_CHROMIUM_PATH and Playwright's own browser (ARCHITECTURE §13.6). */
export const SYSTEM_CHROMIUM_PATHS: readonly string[] = [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
];

export interface ChromiumPathSources {
  /** PDF_CHROMIUM_PATH. */
  configured: string | null;
  /** `chromium.executablePath()` of playwright-core (may throw or point to a missing file). */
  playwrightPath: () => string;
  exists?: (path: string) => boolean;
  systemPaths?: readonly string[];
}

/** First usable Chromium binary, or null. An explicit but missing PDF_CHROMIUM_PATH is not silently replaced. */
export function resolveChromiumPath(src: ChromiumPathSources): string | null {
  const exists = src.exists ?? existsSync;
  if (src.configured) return exists(src.configured) ? src.configured : null;
  try {
    const p = src.playwrightPath();
    if (p && exists(p)) return p;
  } catch {
    // playwright could not compute a path: fall through to the system locations
  }
  return (src.systemPaths ?? SYSTEM_CHROMIUM_PATHS).find((p) => exists(p)) ?? null;
}
