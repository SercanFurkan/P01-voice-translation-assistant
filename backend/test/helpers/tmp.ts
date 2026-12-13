import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dirs: string[] = [];
const closers: Array<() => void> = [];

/** A fresh temp directory removed after the test file finishes (see test/setup.ts). */
export function makeTmpDir(prefix = 'p01-test-'): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/**
 * Run `close` before the temp directories are removed (database connections, file handles). Windows cannot delete
 * a file that is still open, so every handle into a temp directory has to be released first.
 */
export function closeBeforeCleanup(close: () => void): void {
  closers.push(close);
}

export function cleanupTmpDirs(): void {
  const errors: unknown[] = [];
  for (const close of closers.splice(0).reverse()) {
    try {
      close();
    } catch (err) {
      errors.push(err);
    }
  }
  // The retries only bridge the moment until Windows releases a just-closed file; the handles are closed above.
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
  if (errors.length > 0) throw errors[0];
}
