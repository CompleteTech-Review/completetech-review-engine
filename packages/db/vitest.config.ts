import { fileURLToPath } from 'node:url';
import { defaultExclude, defineConfig } from 'vitest/config';
import { OwnedSequencer } from './duration-sequencer.js';

// Only the required core CI job delegates these unconditional tests to the owned
// shards. Local, service and owned invocations retain their normal selection.
const coreJob =
  process.env['CTR_DB_CORE_PARTITION'] === '1' &&
  !process.env['DB_TESTS_REQUIRED'] &&
  !process.env['CTR_FIXTURE_TESTS'] &&
  !process.env['DATABASE_URL'];
const coveredByOwned = [
  'test/admitted-capture-reader.test.ts',
  'test/agent-manifest-binding.test.ts',
  'test/agent-manifest-canonical.test.ts',
  'test/billing-cleanup.test.ts',
  'test/change-area-store.test.ts',
  'test/claim-isolation.test.ts',
  'test/database-boundary.test.ts',
  'test/disposable-postgres-diagnostics.test.ts',
  'test/disposable-postgres-observation.test.ts',
  'test/fixture-controller-stages.test.ts',
  'test/fixture-shutdown-protocol.test.ts',
  'test/fixture-supervisor-initialization.test.ts',
  'test/fixture-supervisor-lifecycle.test.ts',
  'test/fixture-supervisor-pool.test.ts',
  'test/fixture-watchdog-lifecycle.test.ts',
  'test/ingress-observer.test.ts',
  'test/inverse-cleanup-diagnostics.test.ts',
  'test/inverse-diagnostics.test.ts',
  'test/migrate-args.test.ts',
  'test/migration-fixture-cleanup.test.ts',
  'test/migration-fixture-errors.test.ts',
  'test/mock-agent-binding.test.ts',
  'test/mock-agent-catalog.test.ts',
  'test/model-pool-validation.test.ts',
  'test/normalized-findings.test.ts',
  'test/open-pr-head-recovery.test.ts',
  'test/payment-events.test.ts',
  'test/planner-command-candidate.test.ts',
  'test/processing-keys.test.ts',
  'test/register-specialists.test.ts',
  'test/replay-diagnostics.test.ts',
  'test/spend-caps.test.ts',
  'test/trial-entitlement-scenario.test.ts',
  'test/webhook-cleanup-diagnostics.test.ts',
  'test/workflow-handoff.test.ts',
];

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
    ...(coreJob ? { exclude: [...defaultExclude, ...coveredByOwned] } : {}),
    // The migration suite exercises real PostgreSQL DDL and can exceed Vitest's 5s
    // default under load; assertions and coverage are unchanged.
    testTimeout: 15000,
  },
});
