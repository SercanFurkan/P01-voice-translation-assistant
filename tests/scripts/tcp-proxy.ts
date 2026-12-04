/**
 * Minimal TCP proxy for the load check (docs/DEPLOY.md section 10). A raw byte pipe, so WebSocket upgrades pass
 * through untouched, and it can be "restarted": kill() drops every connection and closes the listener (like a
 * reverse proxy restart or reload), start() listens again on the same port.
 *
 * Standalone (acts as an "external" proxy for `load-check.ts --proxy external --url ws://127.0.0.1:8788/ws`):
 *   npx tsx tests/scripts/tcp-proxy.ts --listen 8788 --target 8787
 * Send SIGUSR2 to restart it (down for --down-ms, default 5000).
 */
import { createConnection, createServer, type Server, type Socket } from 'node:net';
import { fileURLToPath } from 'node:url';

export class TcpProxy {
  private server: Server | null = null;
  private readonly sockets = new Set<Socket>();
  /** Connections accepted since creation (for reporting). */
  accepted = 0;

  constructor(
    readonly listenPort: number,
    readonly targetPort: number,
    readonly host = '127.0.0.1',
  ) {}

  get running(): boolean {
    return this.server !== null;
  }

  start(): Promise<void> {
    if (this.server) return Promise.resolve();
    return new Promise((resolve, reject) => {
      const server = createServer((client) => {
        this.accepted++;
        const upstream = createConnection({ host: this.host, port: this.targetPort });
        this.sockets.add(client);
        this.sockets.add(upstream);
        const drop = (): void => {
          client.destroy();
          upstream.destroy();
          this.sockets.delete(client);
          this.sockets.delete(upstream);
        };
        client.on('error', drop);
        upstream.on('error', drop);
        client.on('close', drop);
        upstream.on('close', drop);
        client.setNoDelay(true);
        upstream.setNoDelay(true);
        client.pipe(upstream);
        upstream.pipe(client);
      });
      server.once('error', reject);
      server.listen(this.listenPort, this.host, () => {
        server.off('error', reject);
        this.server = server;
        resolve();
      });
    });
  }

  /** Stops accepting and destroys every open connection immediately. */
  async kill(): Promise<void> {
    const server = this.server;
    this.server = null;
    for (const s of this.sockets) s.destroy();
    this.sockets.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  async restart(downMs: number): Promise<void> {
    await this.kill();
    await new Promise((resolve) => setTimeout(resolve, downMs));
    await this.start();
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  const flag = (name: string, fallback: string): string => (args.includes(name) ? args[args.indexOf(name) + 1]! : fallback);
  const proxy = new TcpProxy(Number(flag('--listen', '8788')), Number(flag('--target', '8787')));
  const downMs = Number(flag('--down-ms', '5000'));
  void proxy.start().then(() => console.log(`tcp-proxy listening on 127.0.0.1:${proxy.listenPort} -> ${proxy.targetPort}; SIGUSR2 restarts (down ${downMs} ms)`));
  process.on('SIGUSR2', () => {
    console.log('tcp-proxy restarting');
    void proxy.restart(downMs).then(() => console.log('tcp-proxy back'));
  });
  process.on('SIGTERM', () => void proxy.kill().then(() => process.exit(0)));
  process.on('SIGINT', () => void proxy.kill().then(() => process.exit(0)));
}
