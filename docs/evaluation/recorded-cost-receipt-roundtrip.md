# Recorded cost receipt round trip

The integration test `packages/evaluation/test/recorded-cost-receipt-roundtrip.integration.test.ts`
records three synthetic cases in owned PostgreSQL and reloads the completed receipt through a
fresh evaluation-store handle before reporting baseline cost evidence. Two cases map to one PR in
the same repository; the third maps to the same PR number in another repository. The test checks
the exact completed precision counts, the two-PR cost denominator, and replay and observation-order
invariance. When one observation is absent, precision remains available and cost is unmeasured.

Run it locally from the repository root with owned PostgreSQL binaries available:

```bash
. ~/tools/env
pnpm install --frozen-lockfile --prefer-offline
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/evaluation exec vitest run test/recorded-cost-receipt-roundtrip.integration.test.ts --maxWorkers=1 --minWorkers=1
```

The test retains the standard owned-fixture gate and closes the fixture in `finally`. This proves
offline reconstruction from committed synthetic evaluation results; it does not publish an
external M1 baseline. External baseline publication remains open for maintainers to supply and
review suitable trusted cost evidence.
