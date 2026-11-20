import { defineConfig } from 'vitest/config';

/**
 * Root Vitest config. Each workspace owns its own `vitest.config.ts`; the glob tolerates
 * workspaces that do not exist yet (or have no config), so `npm test` works at every stage.
 */
export default defineConfig({
  test: {
    projects: ['*/vitest.config.ts'],
  },
});
