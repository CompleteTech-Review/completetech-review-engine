# Mock ledger head turnover

The disposable PostgreSQL suite in `apps/worker/test/mock-ledger.test.mjs` covers
crossed `(runId, expectedHeadSha)` retries across two eligible heads of the same
pull request in the fixed developer mock fixture.

## Scenario

The test seeds two runs (`first` and `second`) on the same pull request, each
with its own head SHA and open `developer-mock-review:<runId>` reservation, and
submits crossed bindings (`first.runId` with `second.headSha`, and
`second.runId` with `first.headSha`) at three points:

1. Before either run executes.
2. After `first` commits while `second` remains `admitted`.
3. After both runs commit, interleaved with valid retries for each run.

Throughout, it asserts that:

- Mismatched requests reject and never invoke the executor callback.
- Neither reservation is consumed or altered; each run keeps a single open
  `reserved` row and at most one receipt row.
- Interleaved valid retries return their own run ID, head SHA, and evidence
  digest with `replayed: true`.
- `inspectMockLedger` returns empty rows before commit and the exact immutable
  usage event row (matching each run's exact reservation ID and evidence digest)
  after commit and across subsequent crossed requests and replays.

## Test command

```bash
CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/worker exec vitest run test/mock-ledger.test.mjs --maxWorkers=1
```

This suite requires an available PostgreSQL binary (owned disposable fixture) or
`DB_TESTS_REQUIRED=1` with `DATABASE_URL`; it is skipped when neither flag is
set.

## Expected rollback behavior

`openReviewExecutionStore` selects the run by
`(id, tenant_id, head_sha)` before taking the pull-request lock, checking
reservations, invoking the executor callback, updating `review_runs`, or
inserting `review_execution_evidence`. A crossed `(runId, expectedHeadSha)`
lookup finds no row and throws `ReviewExecutionStoreError('missing_run')`.

`openTenantDatabase` catches non-`TenantDatabaseError` errors, discards the
connection so PostgreSQL rolls back the transaction, and surfaces
`TenantDatabaseError` with `reason: 'unavailable'`. No receipt is inserted, no
usage trigger fires, and previously committed receipts and immutable
`usage_events` rows remain unchanged.

No production code or fixture flags were changed.
