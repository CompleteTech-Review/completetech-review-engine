import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    include: [
      'test/**/*.test.ts',
      'test/snapshot-admission-loopback.test.mjs',
      'test/observed-mock.pg.test.mjs',
      'test/queue-mock-execution-role.test.mjs',
      'test/queue-mock-role-postgres.test.mjs',
      'test/mock-ledger.test.mjs',
      'test/mock-ledger-competing-outcomes.test.mjs',
    ],
  },
});
