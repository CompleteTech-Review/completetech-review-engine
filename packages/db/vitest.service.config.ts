import { defaultExclude, mergeConfig } from 'vitest/config';
import databaseConfig from './vitest.config.js';

// These suites start their own PostgreSQL clusters and run on the required owned shards.
export default mergeConfig(databaseConfig, {
  test: {
    exclude: [
      ...defaultExclude,
      'test/disposable-postgres.test.ts',
      'test/fixture-catalog-boundary.test.ts',
      'test/fixture-review-regressions.test.ts',
      'test/fixture-slow-postmaster.test.ts',
      'test/migration-fixture.test.ts',
      'test/repository-inverses.test.ts',
    ],
  },
});
