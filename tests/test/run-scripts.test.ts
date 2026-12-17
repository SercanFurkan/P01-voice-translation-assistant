import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const isWindows = process.platform === 'win32';
const scriptsDir = resolve(__dirname, '..', '..', 'scripts');
const START = resolve(scriptsDir, 'start.ps1');
const STOP = resolve(scriptsDir, 'stop.ps1');
/** Ports nothing should listen on during the tests. */
const FREE_PORT = 58731;
const FREE_VITE_PORT = 58732;

function ps(args: string[]) {
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], {
    encoding: 'utf8',
    timeout: 60_000,
  });
}

describe.skipIf(!isWindows)('run scripts (Windows)', { timeout: 60_000 }, () => {
  for (const file of [START, STOP]) {
    it(`parses without errors: ${file.split(/[\\/]/).pop()}`, () => {
      const cmd =
        `$e = $null; $t = $null; [void][System.Management.Automation.Language.Parser]::ParseFile('${file}', [ref]$t, [ref]$e); ` +
        `if ($e.Count -gt 0) { $e | ForEach-Object { $_.Message }; exit 1 } else { exit 0 }`;
      const r = ps(['-Command', cmd]);
      expect(r.stdout + r.stderr).toBe('');
      expect(r.status).toBe(0);
    });
  }

  it('stop.ps1 -DryRun on unused ports stops nothing and exits 0', () => {
    const r = ps(['-File', STOP, '-DryRun', '-Port', String(FREE_PORT), '-VitePort', String(FREE_VITE_PORT)]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('bulunamadi');
    expect(r.stdout).not.toContain('durdurulacak');
  });

  it('start.ps1 -CheckOnly reports a busy port and exits non-zero', async () => {
    const server = createServer();
    await new Promise<void>((ok) => server.listen(FREE_PORT, '127.0.0.1', ok));
    try {
      const r = await new Promise<ReturnType<typeof ps>>((ok) => {
        // Run off the event loop's critical path so the dummy listener stays responsive.
        setImmediate(() => ok(ps(['-File', START, '-CheckOnly', '-Port', String(FREE_PORT)])));
      });
      expect(r.status).not.toBe(0);
      expect(r.stdout).toContain('dolu');
      expect(r.stdout).toContain('stop.cmd');
    } finally {
      await new Promise((ok) => server.close(ok));
    }
  });
});
