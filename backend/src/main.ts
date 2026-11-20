import { ConfigError, loadDotEnv } from './config';
import { startApp } from './app';

async function main(): Promise<void> {
  loadDotEnv();
  const app = await startApp({ env: process.env });

  let stopping = false;
  const shutdown = (signal: string): void => {
    if (stopping) return;
    stopping = true;
    app.context.log.info('shutting down', { signal });
    // Safety net: never hang on shutdown (sessions get up to ~10 s to drain and persist).
    setTimeout(() => process.exit(1), 30_000).unref();
    app.close().then(
      () => process.exit(0),
      () => process.exit(1),
    );
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

main().catch((err: unknown) => {
  if (err instanceof ConfigError) {
    console.error(err.message);
  } else {
    console.error('Failed to start server:', err instanceof Error ? err.message : 'unknown error');
  }
  process.exit(1);
});
