import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    name: 'integration',
    include: ['test/**/*.test.ts'],
    environment: 'node',
  },
});
