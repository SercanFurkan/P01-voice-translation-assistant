import { ConfigError, loadDotEnv } from './config';
import { startApp } from './app';

async function main(): Promise<void> {
  loadDotEnv();
  // Handlers first: a signal that arrives while the server is still starting must not use the default (kill) action.
  let app: Awaited<ReturnType<typeof startApp>> | null = null;
  let pendingSignal = null as string | null;
  let stopping = false;
  const shutdown = (signal: string): void => {
    if (!app) {
      pendingSignal = signal;
      return;
    }
    if (stopping) return;
    stopping = true;
    app.context.log.info('shutting down', { signal });
    app.beginDrain(); // /readyz 503 and no new WebSocket upgrades while sessions end
    // Safety net: never hang on shutdown (sessions get up to ~10 s to drain and persist).
    setTimeout(() => process.exit(1), 30_000).unref();
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
  app = await startApp({ env: process.env });
  if (pendingSignal) shutdown(pendingSignal);
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) {
    console.error(err.message);
  } else {
    console.error('Failed to start server:', err instanceof Error ? err.message : 'unknown error');
  }
  process.exit(1);
});
