import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
    // The migration suite exercises real PostgreSQL DDL and can exceed Vitest's 5s
    // default under load; assertions and coverage are unchanged.
    testTimeout: 15000,
  },
});
