import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

export default defineConfig({
  resolve: {
    alias: {
      // Works even before the workspace symlink exists; same file the workspace resolves to.
      '@p01/shared': fileURLToPath(new URL('../shared/src/protocol.ts', import.meta.url)),
    },
  },
  test: {
    name: 'speech',
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});
