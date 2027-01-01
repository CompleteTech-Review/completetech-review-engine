# Observed stage cancellation against PostgreSQL

Run the owned worker integration with disposable PostgreSQL enabled:

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/worker exec vitest run test/observed-stage-store-cancellation.test.ts --maxWorkers=1
```

The test uses the observed mock manifest and restricted tenant role. An async worker
start barrier waits until both required stage workers have started, then cancels the
second stage and waits for the executor to drain it. It checks that cancellation
leaves the run admitted with no receipt, findings, or observation evidence. Retrying
the same run must commit one completed receipt and the expected evidence; a replay
must not duplicate it. An uninterrupted run is the persistence control.

This verifies the existing store transaction contract with the owned disposable
database fixture. It does not change runtime scheduling, schema, or Temporal behavior.
