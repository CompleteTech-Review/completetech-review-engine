import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';
import { OwnedSequencer } from './duration-sequencer.js';

export default defineConfig({
  resolve: {
    alias: {
      '@ctr/core/interview-rubrics': fileURLToPath(
        new URL('../core/src/interview-rubrics.ts', import.meta.url),
      ),
      // The DB tests exercise the core lifecycle reconstructor. Resolve it from source
      // so the dedicated `pnpm --filter @ctr/db test` CI job does not need a prior
      // `@ctr/core` build (dist/ is gitignored).
      '@ctr/core': fileURLToPath(new URL('../core/src/index.ts', import.meta.url)),
    },
  },
  test: {
    sequence: { sequencer: OwnedSequencer },
    environment: 'node',
    // Runs once before test workers can create or drop their temporary schemas.
    globalSetup: ['./test/support/database-preflight.ts'],
    include: ['test/**/*.test.ts'],
    // The migration suite exercises real PostgreSQL DDL and can exceed Vitest's 5s
    // default under load; assertions and coverage are unchanged.
    testTimeout: 15000,
  },
});
