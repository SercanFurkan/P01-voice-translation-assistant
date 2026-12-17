import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: { '@p01/shared': fileURLToPath(new URL('../shared/src/protocol.ts', import.meta.url)) },
  },
  test: {
    name: 'extension',
    environment: 'node',
    include: ['test/**/*.test.{ts,tsx}'],
  },
});
