/**
 * Load check (manual, mock mode): N concurrent meetings, a proxy restart in the middle, resume of every session.
 * Acceptance item of issue #11, see docs/DEPLOY.md section 10. NOT part of `npm test`.
 *
 *   npx tsx tests/scripts/load-check.ts --sessions 10,25,50 --minutes 3 --restart-after 60s --down-for 5s
 *   npx tsx tests/scripts/load-check.ts --sessions 10 --minutes 1 --restart-after 20s       (quick run)
 *
 * Proxy: by default a built-in TCP proxy (tcp-proxy.ts) sits between the clients and the backend and is killed and
 * restarted from the script. With `--proxy external --url ws://127.0.0.1:8788/ws` the clients use your proxy
 * (Caddy, nginx, or `npx tsx tests/scripts/tcp-proxy.ts --listen 8788 --target <backend port>`); the script
 * starts the backend on `--backend-port` (default 8787), prints when to restart the proxy and waits for it.
 *
 * The backend runs as its own node process (MOCK_MODE=true, no key, no network), so RSS and event-loop delay from
 * /api/metrics describe the server alone, not this script. Exit code 1 when a pass criterion fails.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { setTimeout as sleep } from 'node:timers/promises';
import { AUDIO_FORMAT, AUDIO_FRAME_BYTES, AUDIO_FRAME_DURATION_MS, PROTOCOL_VERSION, type MetricsResponse, type ServerMessageV3 } from '@p01/shared';
import { WebSocket } from 'ws';
import { TcpProxy } from './tcp-proxy';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const ORIGIN = 'http://127.0.0.1:5173';

/* ------------------------------------------------------------------ options */

const args = process.argv.slice(2);
const flag = (name: string, fallback?: string): string | undefined => (args.includes(name) ? args[args.indexOf(name) + 1] : fallback);
const seconds = (v: string): number => (v.endsWith('ms') ? Number(v.slice(0, -2)) / 1000 : Number(v.replace(/s$/, '')));
const opts = {
  sessions: (flag('--sessions', '10') as string).split(',').map(Number),
  minutes: Number(flag('--minutes', '3')),
  restartAfterS: seconds(flag('--restart-after', '60') as string),
  downForS: seconds(flag('--down-for', '5') as string),
  proxy: (flag('--proxy', 'builtin') as 'builtin' | 'external'),
  url: flag('--url'),
  backendPort: Number(flag('--backend-port', '0')),
};
if (opts.proxy === 'external' && !opts.url) throw new Error('--proxy external needs --url ws://host:port/ws');

/* ------------------------------------------------------------------ helpers */

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const port = (s.address() as { port: number }).port;
      s.close(() => resolve(port));
    });
  });
}

function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((p / 100) * sorted.length) - 1))]!;
}
const fmt = (v: number | null, digits = 0): string => (v === null ? 'n/a' : v.toFixed(digits));
const tcpUp = (port: number): Promise<boolean> =>
  new Promise((resolve) => {
    const s = createConnection({ host: '127.0.0.1', port });
    s.once('connect', () => { s.destroy(); resolve(true); });
    s.once('error', () => resolve(false));
  });

/* ------------------------------------------------------------------ backend */

interface Backend {
  port: number;
  stop(): Promise<{ errorLines: string[]; warnLines: number }>;
  metrics(): Promise<MetricsResponse>;
}

async function startBackend(port: number, n: number): Promise<Backend> {
  const dataDir = mkdtempSync(join(tmpdir(), 'p01-load-'));
  const errorLines: string[] = [];
  let warnLines = 0;
  const child: ChildProcess = spawn(process.execPath, ['--import', 'tsx', 'src/main.ts'], {
    cwd: join(ROOT, 'backend'),
    stdio: ['ignore', 'pipe', 'pipe'],
    env: {
      PATH: process.env.PATH ?? '',
      HOME: process.env.HOME ?? '',
      MOCK_MODE: 'true',
      AUTH_REQUIRED: 'false',
      LIVE_NOTES: 'false',
      DATA_DIR: dataDir,
      HOST: '127.0.0.1',
      PORT: String(port),
      ALLOWED_ORIGINS: ORIGIN,
      LOG_LEVEL: 'info',
      SESSION_LIMIT: String(Math.max(60, n + 5)),
      USER_SESSION_LIMIT: String(Math.max(60, n + 5)),
      WS_CONNECTIONS_PER_IP: '200',
      TRUST_PROXY: 'loopback',
      DAILY_COST_LIMIT_USD: '',
      USER_DAILY_MINUTES: '0',
    },
  });
  const onLine = (line: string): void => {
    if (/"level":"error"/.test(line)) errorLines.push(line.slice(0, 300));
    else if (/"level":"warn"/.test(line)) warnLines++;
  };
  for (const stream of [child.stdout!, child.stderr!]) {
    let buf = '';
    stream.on('data', (d: Buffer) => {
      buf += d.toString();
      let i;
      while ((i = buf.indexOf('\n')) >= 0) { onLine(buf.slice(0, i)); buf = buf.slice(i + 1); }
    });
  }
  const url = `http://127.0.0.1:${port}`;
  for (let i = 0; i < 100; i++) {
    if (child.exitCode !== null) throw new Error('backend exited during startup');
    try { if ((await fetch(`${url}/healthz`)).ok) break; } catch { /* not up yet */ }
    await sleep(200);
  }
  return {
    port,
    metrics: async () => (await (await fetch(`${url}/api/metrics`)).json()) as MetricsResponse,
    stop: async () => {
      child.kill('SIGTERM');
      await Promise.race([new Promise((r) => child.once('exit', r)), sleep(15_000)]);
      if (child.exitCode === null) child.kill('SIGKILL');
      rmSync(dataDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      return { errorLines, warnLines };
    },
  };
}

/* ------------------------------------------------------------------ client */

type Phase = 'connecting' | 'active' | 'down' | 'refused' | 'failed' | 'ended';
const NETWORK_ERROR = /ECONNRESET|ECONNREFUSED|socket hang up|closed|EPIPE|ETIMEDOUT|Unexpected server response: 502/i;

class LoadClient {
  phase: Phase = 'connecting';
  socket: WebSocket | null = null;
  sessionId = '';
  resumeToken = '';
  readonly finalIds = new Set<string>();
  readonly pipelineMs: number[] = [];
  /** Same samples, but after a resume the time spent down is subtracted (audio was not sent while down, so the audio timeline lags the wall clock by that much). */
  readonly rawPipelineMs: number[] = [];
  readonly errors = new Map<string, number>();
  dropAt = 0;
  finalsBefore: number | null = null;
  finalsAtResume = 0;
  resumedAt = 0;
  resumeAttempts = 0;
  duplicates = 0;
  missingAfterResume = 0;
  droppedOnce = false;
  private stopped = false;

  constructor(private readonly url: string, private readonly timeline: { proxyUpAt: number }) {}

  err(code: string): void { this.errors.set(code, (this.errors.get(code) ?? 0) + 1); }

  connect(resume: boolean): Promise<void> {
    return new Promise((resolve) => {
      const ws = new WebSocket(this.url, { origin: ORIGIN, handshakeTimeout: 5000 });
      this.socket = ws;
      let settled = false;
      const settle = (): void => { if (!settled) { settled = true; resolve(); } };
      ws.on('open', () => {
        if (resume) ws.send(JSON.stringify({ type: 'session.resume', protocolVersion: PROTOCOL_VERSION, sessionId: this.sessionId, resumeToken: this.resumeToken }));
        else ws.send(JSON.stringify({ type: 'session.start', protocolVersion: PROTOCOL_VERSION, config: { sourceLanguage: 'tr', targetLanguage: 'en', bidirectional: true, audioSources: ['mic'] }, audio: AUDIO_FORMAT }));
      });
      ws.on('message', (data, isBinary) => {
        if (isBinary) return;
        this.onMessage(JSON.parse(data.toString()) as ServerMessageV3);
        if (this.phase !== 'connecting' && this.phase !== 'down') settle();
      });
      ws.on('error', (e) => {
        if (!NETWORK_ERROR.test(e.message)) this.err(`ws_error:${e.message.slice(0, 40)}`);
        settle();
      });
      ws.on('close', () => {
        if (this.socket === ws) this.onClose();
        settle();
      });
    });
  }

  private onMessage(m: ServerMessageV3): void {
    switch (m.type) {
      case 'session.started':
        this.sessionId = m.sessionId;
        this.resumeToken = m.resumeToken;
        this.phase = 'active';
        break;
      case 'session.snapshot': {
        const known = new Set(m.segments.map((s) => s.id));
        for (const id of this.finalIds) if (!known.has(id)) this.missingAfterResume++;
        for (const id of known) this.finalIds.add(id);
        this.finalsAtResume = this.finalIds.size;
        this.resumedAt = Date.now();
        this.phase = 'active';
        break;
      }
      case 'transcript.final':
        if (this.finalIds.has(m.segment.id)) this.duplicates++;
        this.finalIds.add(m.segment.id);
        break;
      case 'translation.final':
        this.rawPipelineMs.push(m.pipelineMs);
        this.pipelineMs.push(this.resumedAt > 0 ? Math.max(0, m.pipelineMs - (this.resumedAt - this.dropAt)) : m.pipelineMs);
        break;
      case 'translation.failed':
        this.err(m.error.code);
        break;
      case 'error':
        this.err(m.error.code);
        if (m.fatal) this.phase = this.droppedOnce && this.resumedAt === 0 ? 'failed' : 'refused';
        break;
      default:
        break;
    }
  }

  private onClose(): void {
    if (this.stopped || this.phase === 'refused' || this.phase === 'failed' || this.phase === 'ended') return;
    if (this.phase === 'active' && !this.droppedOnce) {
      this.droppedOnce = true;
      this.dropAt = Date.now();
      this.finalsBefore = this.finalIds.size;
    }
    if (this.phase === 'active' || this.phase === 'connecting') {
      if (this.sessionId === '') { this.phase = 'failed'; return; }
      this.phase = 'down';
      void this.reconnectLoop();
    }
  }

  /** Reconnect with exponential backoff and jitter (like the frontend client), then session.resume. */
  private async reconnectLoop(): Promise<void> {
    const deadline = Date.now() + 90_000;
    for (let attempt = 0; Date.now() < deadline && !this.stopped; attempt++) {
      await sleep(Math.min(2000, 250 * 2 ** attempt) + Math.random() * 250);
      this.resumeAttempts++;
      this.resumedAt = 0;
      await this.connect(true);
      if (this.phase === 'active' && this.resumedAt > 0) return;
      if (this.phase === 'refused' || this.phase === 'failed') { this.phase = 'failed'; return; }
      this.phase = 'down';
    }
    if (!this.stopped) { this.phase = 'failed'; this.err('resume_timeout'); }
  }

  sendFrames(count: number): void {
    if (this.phase !== 'active' || this.socket?.readyState !== WebSocket.OPEN) return;
    const frame = Buffer.alloc(AUDIO_FRAME_BYTES);
    for (let i = 0; i < count; i++) this.socket.send(frame);
  }

  async end(): Promise<void> {
    this.stopped = true;
    const ws = this.socket;
    if (this.phase !== 'active' || !ws || ws.readyState !== WebSocket.OPEN) { ws?.terminate(); return; }
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, 20_000);
      ws.on('message', (data, isBinary) => {
        if (!isBinary && (JSON.parse(data.toString()) as { type: string }).type === 'session.ended') { clearTimeout(timer); resolve(); }
      });
      ws.on('close', () => { clearTimeout(timer); resolve(); });
      ws.send(JSON.stringify({ type: 'session.end' }));
    });
    this.phase = 'ended';
    ws.terminate();
  }
}

/* ------------------------------------------------------------------ one run */

interface Row {
  n: number; started: number; refused: number; resumedOk: number; resumeFailed: number;
  resumeP50: number | null; resumeP95: number | null; pipeP50: number | null; pipeP95: number | null;
  srvPipeP50: number | null; srvPipeP95: number | null; rawPipeP95: number | null;
  finalsBefore: number; finalsAfter: number; duplicates: number; missing: number;
  rssMb: number; loopP95: number | null; errors: Record<string, number>; backendErrorLines: number; backendWarnLines: number;
  pass: boolean; why: string[];
}

async function run(n: number): Promise<Row> {
  console.log(`\n=== N = ${n}: ${opts.minutes} min, proxy restart after ${opts.restartAfterS}s, down ${opts.downForS}s (${opts.proxy} proxy) ===`);
  const backend = await startBackend(opts.backendPort || (await freePort()), n);
  let proxy: TcpProxy | null = null;
  let url: string;
  let proxyPort: number;
  if (opts.proxy === 'builtin') {
    proxyPort = await freePort();
    proxy = new TcpProxy(proxyPort, backend.port);
    await proxy.start();
    url = `ws://127.0.0.1:${proxyPort}/ws`;
  } else {
    url = opts.url!;
    proxyPort = Number(new URL(url).port || 80);
    console.log(`backend on 127.0.0.1:${backend.port}; clients use ${url}`);
  }

  const timeline = { proxyUpAt: 0 };
  const clients = Array.from({ length: n }, () => new LoadClient(url, timeline));
  await Promise.all(clients.map(async (c, i) => { await sleep(i * 30); await c.connect(false); }));
  const started = clients.filter((c) => c.phase === 'active').length;
  const refused = clients.filter((c) => c.phase === 'refused' || c.phase === 'failed').length;
  console.log(`started ${started}, refused ${refused}`);

  // Real-time 100 ms PCM frames; a late tick sends the frames it owes (no catch-up for time spent down).
  let last = Date.now();
  const ticker = setInterval(() => {
    const now = Date.now();
    const due = Math.max(1, Math.min(5, Math.round((now - last) / AUDIO_FRAME_DURATION_MS)));
    last = now;
    for (const c of clients) c.sendFrames(due);
  }, AUDIO_FRAME_DURATION_MS);

  let peakRss = 0;
  let peakLoop: number | null = null;
  const sample = async (): Promise<void> => {
    try {
      const m = await backend.metrics();
      peakRss = Math.max(peakRss, m.process.rssBytes);
      if (m.process.eventLoopDelayP95Ms !== null) peakLoop = Math.max(peakLoop ?? 0, m.process.eventLoopDelayP95Ms);
    } catch { /* backend busy: next sample */ }
  };
  const sampler = setInterval(() => void sample(), 5000);

  const t0 = Date.now();
  await sleep(opts.restartAfterS * 1000);
  console.log(`restarting proxy at ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  if (proxy) {
    await proxy.kill();
    await sleep(opts.downForS * 1000);
    await proxy.start();
  } else {
    console.log('>>> RESTART THE PROXY NOW (kill and start it; this script waits up to 120 s)');
    const waitDeadline = Date.now() + 120_000;
    while (Date.now() < waitDeadline && clients.filter((c) => c.droppedOnce).length < Math.ceil(started / 2)) await sleep(250);
    while (Date.now() < waitDeadline && !(await tcpUp(proxyPort))) await sleep(100);
  }
  timeline.proxyUpAt = Date.now();
  console.log('proxy back up, waiting for resumes');
  const resumeDeadline = Date.now() + 60_000;
  while (Date.now() < resumeDeadline && clients.some((c) => c.droppedOnce && c.resumedAt === 0 && c.phase !== 'failed')) await sleep(200);

  const remaining = opts.minutes * 60_000 - (Date.now() - t0);
  if (remaining > 0) await sleep(remaining);
  clearInterval(ticker);
  await sample();
  clearInterval(sampler);
  const m = await backend.metrics();
  await Promise.all(clients.map((c) => c.end()));
  if (proxy) await proxy.kill();
  const { errorLines, warnLines } = await backend.stop();

  const dropped = clients.filter((c) => c.droppedOnce);
  const resumed = dropped.filter((c) => c.resumedAt > 0 && c.phase !== 'failed');
  const resumeMs = resumed.map((c) => Math.max(0, c.resumedAt - Math.max(c.dropAt, timeline.proxyUpAt)));
  const resumeMsFromDrop = resumed.map((c) => c.resumedAt - c.dropAt);
  const allPipe = clients.flatMap((c) => c.pipelineMs);
  const rawPipeP95 = percentile(clients.flatMap((c) => c.rawPipelineMs), 95);
  const errors: Record<string, number> = {};
  for (const c of clients) for (const [k, v] of c.errors) errors[k] = (errors[k] ?? 0) + v;
  const mean = (xs: number[]): number => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const row: Row = {
    n, started, refused,
    resumedOk: resumed.length, resumeFailed: dropped.length - resumed.length,
    resumeP50: percentile(resumeMs, 50), resumeP95: percentile(resumeMs, 95),
    pipeP50: percentile(allPipe, 50), pipeP95: percentile(allPipe, 95),
    srvPipeP50: m.pipelineMs.p50, srvPipeP95: m.pipelineMs.p95, rawPipeP95,
    finalsBefore: mean(dropped.map((c) => c.finalsBefore ?? 0)),
    finalsAfter: mean(dropped.map((c) => c.finalIds.size - c.finalsAtResume)),
    duplicates: clients.reduce((a, c) => a + c.duplicates, 0),
    missing: clients.reduce((a, c) => a + c.missingAfterResume, 0),
    rssMb: Math.max(peakRss, m.process.rssBytes) / 1024 / 1024,
    loopP95: peakLoop,
    errors, backendErrorLines: errorLines.length, backendWarnLines: warnLines,
    pass: true, why: [],
  };
  void resumeMsFromDrop;
  if (row.started === 0) row.why.push('no session started');
  if (row.resumedOk < dropped.length || dropped.length < row.started) row.why.push('not 100 % resumed');
  if (row.pipeP95 === null || row.pipeP95 >= 3000) row.why.push(`pipelineMs p95 ${fmt(row.pipeP95)} >= 3000`);
  if (row.loopP95 === null || row.loopP95 >= 100) row.why.push(`event-loop p95 ${fmt(row.loopP95, 1)} >= 100 ms`);
  if (row.backendErrorLines > 0) row.why.push(`${row.backendErrorLines} backend error log lines`);
  if (row.duplicates > 0) row.why.push(`${row.duplicates} duplicate final segment ids`);
  if (row.missing > 0) row.why.push(`${row.missing} finals missing from the resume snapshot`);
  row.pass = row.why.length === 0;
  for (const line of errorLines.slice(0, 3)) console.log(`  backend error line: ${line}`);
  return row;
}

/* ------------------------------------------------------------------ report */

function printTable(rows: Row[]): void {
  const head = ['N', 'started', 'refused', 'resumed ok', 'resume failed', 'resume p50 ms', 'resume p95 ms', 'pipelineMs p50 (clients, down time removed)', 'pipelineMs p95 (clients, down time removed)', 'pipelineMs p95 raw (clients)', 'pipelineMs p50 / p95 (server)', 'finals before / after (avg per session)', 'dup ids', 'missing', 'RSS MB (peak)', 'event-loop p95 ms (peak)', 'errors by code', 'backend error / warn lines', 'result'];
  const lines = rows.map((r) => [
    r.n, r.started, r.refused, r.resumedOk, r.resumeFailed, fmt(r.resumeP50), fmt(r.resumeP95), fmt(r.pipeP50), fmt(r.pipeP95), fmt(r.rawPipeP95),
    `${fmt(r.srvPipeP50)} / ${fmt(r.srvPipeP95)}`, `${r.finalsBefore.toFixed(1)} / ${r.finalsAfter.toFixed(1)}`, r.duplicates, r.missing,
    r.rssMb.toFixed(0), fmt(r.loopP95, 1), Object.keys(r.errors).length ? JSON.stringify(r.errors) : 'none', `${r.backendErrorLines} / ${r.backendWarnLines}`,
    r.pass ? 'PASS' : `FAIL (${r.why.join('; ')})`,
  ].join(' | '));
  console.log('\n| ' + head.join(' | ') + ' |');
  console.log('|' + head.map(() => '---').join('|') + '|');
  for (const l of lines) console.log('| ' + l + ' |');
  console.log(`\nproxy: ${opts.proxy}; each run ${opts.minutes} min, restart after ${opts.restartAfterS}s, down ${opts.downForS}s; resume ms is measured from the moment the proxy accepts connections again`);
}

const rows: Row[] = [];
for (const n of opts.sessions) rows.push(await run(n));
printTable(rows);
process.exit(rows.every((r) => r.pass) ? 0 : 1);
