import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig, loadEnv } from 'vite';
import { resolveAuthMode } from './src/auth/auth-mode';

const backend = process.env.BACKEND_URL ?? 'http://127.0.0.1:8787';

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_');
  // Throws for a production build that would ship mock accounts (see auth-mode.ts).
  const authMode = resolveAuthMode({
    mode,
    VITE_AUTH_MODE: env.VITE_AUTH_MODE,
    VITE_ALLOW_MOCK_AUTH: env.VITE_ALLOW_MOCK_AUTH,
  });

  return {
    plugins: [react()],
    define: { __AUTH_MODE__: JSON.stringify(authMode) },
    resolve: {
      alias: {
        // The shared contract is consumed as TypeScript source (no build step).
        '@p01/shared': fileURLToPath(new URL('../shared/src/protocol.ts', import.meta.url)),
      },
    },
    worker: { format: 'es' },
    server: {
      port: 5173,
      proxy: {
        '/api': { target: backend, changeOrigin: false },
        '/ws': { target: backend.replace(/^http/, 'ws'), ws: true, changeOrigin: false },
      },
    },
    build: { outDir: 'dist', sourcemap: true },
  };
});
