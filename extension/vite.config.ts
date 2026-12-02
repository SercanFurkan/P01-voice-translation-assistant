import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

/**
 * Builds a loadable unpacked extension into dist/: manifest.json (from public/), background.js (service worker),
 * and the offscreen, side panel and permission pages. No secrets are bundled; the backend URL is the only
 * build-time setting (VITE_BACKEND_URL, default http://127.0.0.1:8787).
 */
export default defineConfig({
  plugins: [react()],
  base: '',
  resolve: { alias: { '@p01/shared': here('../shared/src/protocol.ts') } },
  worker: { format: 'es' },
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    sourcemap: true,
    modulePreload: false,
    rollupOptions: {
      input: {
        background: here('src/background/index.ts'),
        offscreen: here('offscreen.html'),
        sidepanel: here('sidepanel.html'),
        permissions: here('permissions.html'),
      },
      output: {
        entryFileNames: (chunk) => (chunk.name === 'background' ? 'background.js' : 'assets/[name]-[hash].js'),
      },
    },
  },
});
