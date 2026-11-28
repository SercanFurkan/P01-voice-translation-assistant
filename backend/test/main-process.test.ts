import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { makeTmpDir } from './helpers/tmp';

const backendDir = fileURLToPath(new URL('..', import.meta.url));
const tsxCli = fileURLToPath(new URL('../../node_modules/tsx/dist/cli.mjs', import.meta.url));

/** Starts the real entry point (src/main.ts) as a child process and drives it over HTTP + SIGTERM. */
describe('main.ts (real process)', () => {
  it('starts in mock mode without .env, serves the API, never prints keys, exits 0 on SIGTERM (POSIX)', async () => {
    const child = spawn(process.execPath, [tsxCli, 'src/main.ts'], {
      cwd: backendDir,
      env: {
        ...process.env,
        MOCK_MODE: 'true',
        PORT: '0',
        HOST: '127.0.0.1',
        DATA_DIR: makeTmpDir('p01-data-'),
        ANTHROPIC_API_KEY: 'sk-ant-api03-PROCESSLEAKTEST000',
        SONIOX_API_KEY: 'soniox-PROCESSLEAKTEST000',
        LOG_LEVEL: 'debug',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stdout.on('data', (d) => (out += d.toString()));
    child.stderr.on('data', (d) => (out += d.toString()));
    const exited = new Promise<number | null>((resolve) => child.on('exit', (code) => resolve(code)));

    try {
      const url = await new Promise<string>((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error(`server did not start. Output:\n${out}`)), 15_000);
        const check = setInterval(() => {
          const m = out.match(/"url":"(http:\/\/[^"]+)"/);
          if (m) {
            clearInterval(check);
            clearTimeout(timer);
            resolve(m[1]!);
          }
        }, 50);
      });

      const health = await (await fetch(`${url}/api/health`)).json();
      expect(health).toMatchObject({ status: 'ok', services: { stt: { mode: 'mock' }, translator: { mode: 'mock' } } });

      child.kill('SIGTERM');
      const code = await exited;
      // Windows has no POSIX signals: kill() terminates the child outright, so its SIGTERM
      // handler never runs and there is no exit code or shutdown log to check.
      if (process.platform !== 'win32') {
        expect(code).toBe(0);
        expect(out).toContain('shutting down');
      }
      expect(out).not.toContain('PROCESSLEAKTEST');
    } finally {
      child.kill('SIGKILL');
    }
  }, 30_000);

  it('exits with code 1 and a clear message on invalid configuration (no values echoed)', async () => {
    const child = spawn(process.execPath, [tsxCli, 'src/main.ts'], {
      cwd: backendDir,
      env: { ...process.env, MOCK_MODE: 'true', PORT: 'not-a-port', ANTHROPIC_API_KEY: 'sk-ant-api03-PROCESSLEAKTEST000' },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let out = '';
    child.stderr.on('data', (d) => (out += d.toString()));
    child.stdout.on('data', (d) => (out += d.toString()));
    const code = await new Promise<number | null>((resolve) => child.on('exit', (c) => resolve(c)));
    expect(code).toBe(1);
    expect(out).toContain('PORT must be an integer');
    expect(out).not.toContain('not-a-port');
    expect(out).not.toContain('PROCESSLEAKTEST');
  }, 30_000);
});
