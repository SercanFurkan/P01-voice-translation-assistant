import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

const isWindows = process.platform === 'win32';
const repoRoot = resolve(__dirname, '..', '..');
const START = resolve(repoRoot, 'scripts', 'start.ps1');
const STOP = resolve(repoRoot, 'scripts', 'stop.ps1');
/** Ports nothing should listen on during the tests. */
const FREE_PORT = 58731;
const FREE_VITE_PORT = 58732;
const BUSY_PORT = 58733;

function ps(args: string[]) {
  return spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', ...args], {
    encoding: 'utf8',
    timeout: 90_000,
  });
}

const children: ChildProcess[] = [];
afterEach(() => {
  for (const c of children.splice(0)) {
    if (c.pid) spawnSync('taskkill.exe', ['/PID', String(c.pid), '/T', '/F']);
  }
});

function portListening(port: number): boolean {
  const r = ps(['-Command', `if (Get-NetTCPConnection -State Listen -LocalPort ${port} -ErrorAction SilentlyContinue) { exit 0 } else { exit 1 }`]);
  return r.status === 0;
}

async function waitListening(port: number): Promise<void> {
  for (let i = 0; i < 40; i++) {
    if (portListening(port)) return;
    await new Promise((ok) => setTimeout(ok, 300));
  }
  throw new Error(`dummy listener never came up on ${port}`);
}

/** A node listener whose command line contains the repo path, so the scripts treat it as ours. */
function ourListener(port: number): ChildProcess {
  const code = `require('net').createServer().listen(${port},'127.0.0.1');setInterval(()=>{},1000)`;
  const c = spawn(process.execPath, ['-e', code, repoRoot], { stdio: 'ignore' });
  children.push(c);
  return c;
}

/** A non-node (PowerShell) listener: never ours. */
function foreignListener(port: number): ChildProcess {
  const code = `$l = [System.Net.Sockets.TcpListener]::new([System.Net.IPAddress]::Parse('127.0.0.1'), ${port}); $l.Start(); Start-Sleep -Seconds 120`;
  const c = spawn('powershell.exe', ['-NoProfile', '-Command', code], { stdio: 'ignore' });
  children.push(c);
  return c;
}

describe.skipIf(!isWindows)('run scripts (Windows)', { timeout: 120_000 }, () => {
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

  it('stop.ps1 stops a listener of this repo (command line contains the repo path)', async () => {
    ourListener(BUSY_PORT);
    await waitListening(BUSY_PORT);
    const r = ps(['-File', STOP, '-Port', String(BUSY_PORT), '-VitePort', String(FREE_VITE_PORT)]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Minuvo durdu');
    expect(portListening(BUSY_PORT)).toBe(false);
  });

  it('start.ps1 without -Update uses local code and runs no git network command', () => {
    const r = ps(['-File', START, '-PlanOnly', '-NoBrowser', '-Port', String(FREE_PORT)]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Yerel kod kullaniliyor');
    expect(r.stdout).not.toMatch(/Guncelleme|fetch|pull/);
  });

  it('start.ps1 -Update announces the update step', () => {
    const r = ps(['-File', START, '-PlanOnly', '-Update', '-NoBrowser', '-Port', String(FREE_PORT)]);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Guncelleme (-Update)');
  });

  it('start.ps1 restarts when the busy port belongs to this repo', async () => {
    ourListener(BUSY_PORT);
    await waitListening(BUSY_PORT);
    const r = ps(['-File', START, '-CheckOnly', '-NoBrowser', '-Port', String(BUSY_PORT)]);
    expect(r.stdout).toContain('durduruluyor');
    expect(r.stdout).not.toContain('ait degil');
    expect(portListening(BUSY_PORT)).toBe(false);
  });

  it('start.ps1 fails when the busy port belongs to a foreign process', async () => {
    const c = foreignListener(BUSY_PORT);
    await waitListening(BUSY_PORT);
    const r = ps(['-File', START, '-CheckOnly', '-NoBrowser', '-Port', String(BUSY_PORT)]);
    expect(r.status).not.toBe(0);
    expect(r.stdout).toContain('dolu');
    expect(r.stdout).toContain('ait degil');
    expect(portListening(BUSY_PORT)).toBe(true);
    expect(c.exitCode).toBeNull();
  });

  describe('start.ps1 extension origin check', () => {
    const EXT = 'chrome-extension://ipamjgmklnicjihomadkbgkhpfbbmipj';
    // Own mock server on a free port (never 8787) in a child process (spawnSync blocks this event loop):
    // 101 for the allowed origin, 403 otherwise.
    const SERVER_JS = `
      const http = require('http');
      const allowed = process.argv[1] === 'allow';
      const s = http.createServer();
      s.on('upgrade', (req, sock) => {
        if (allowed && req.headers.origin === '${EXT}') sock.end('HTTP/1.1 101 Switching Protocols\\r\\nUpgrade: websocket\\r\\nConnection: Upgrade\\r\\n\\r\\n');
        else sock.end('HTTP/1.1 403 Forbidden\\r\\nContent-Length: 0\\r\\n\\r\\n');
      });
      s.listen(0, '127.0.0.1', () => console.log('PORT=' + s.address().port));
    `;
    async function mock(allowed: boolean): Promise<number> {
      const c = spawn(process.execPath, ['-e', SERVER_JS, allowed ? 'allow' : 'deny'], { stdio: ['ignore', 'pipe', 'ignore'] });
      children.push(c);
      return await new Promise<number>((res) => c.stdout!.on('data', (d: Buffer) => { const m = /PORT=(\d+)/.exec(String(d)); if (m) res(Number(m[1])); }));
    }

    it.skipIf(!isWindows)('reports "izinli" when the upgrade is accepted', async () => {
      const port = await mock(true);
      const r = ps(['-File', START, '-ExtensionCheckOnly', '-Port', String(port)]);
      expect(r.stdout).toContain('Eklenti baglantisi: izinli');
    });

    it.skipIf(!isWindows)('warns with the origin to add when the upgrade is refused (403)', async () => {
      const port = await mock(false);
      const r = ps(['-File', START, '-ExtensionCheckOnly', '-Port', String(port)]);
      expect(r.stdout).toContain('403');
      expect(r.stdout).toContain(`,${EXT}`);
      expect(r.stdout).toContain('ALLOWED_ORIGINS');
    });
  });
});
