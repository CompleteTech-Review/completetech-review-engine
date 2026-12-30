# Developer mock usage posting rollback and retry recovery

`apps/worker/test/mock-posting-rollback-retry.test.mjs` extends the owned PostgreSQL
developer ledger evidence from `mock-ledger.test.mjs` with a recovery scenario across
execution store replacement for the fixed zero-cost developer fixture tenant
(`4bceca2b-8246-84fa-be81-1d9a5f874e6e`).

## Scenario

1. The test seeds a single `admitted` run and one open, zero-cost, one-unit
   `usage_reservations` row using `startReviewExecutionFixture()`, keeping database
   setup local to the test. It snapshots the original reservation row before execution.
2. It installs a disposable `BEFORE INSERT` trigger (`reject_mock_usage`) on
   `usage_events` that raises an exception, then runs the execution callback through a
   store instance backed by its own `openTenantDatabase` pool. The callback executes once
   and returns a terminal `failed` outcome (`execution_failed`), after which ledger
   posting fails and the transaction rolls back with `unavailable`.
3. After closing the initial store database, a separate connection verifies that the
   transaction rolled back cleanly:
   - `review_runs` remains `admitted` with null `decision`, `started_at` and
     `completed_at`.
   - `review_execution_evidence` has no rows for the run.
   - `inspectMockLedger` returns no usage events for the run.
   - `usage_reservations` matches the original snapshot unchanged.
4. The disposable trigger and function are removed (also guarded in a `finally` block).
   Two fresh store instances, each backed by its own `openTenantDatabase` pool, race on
   the identical request. If one encounters a bounded lock wait, that store retries the
   identical request. The assertions require:
   - The retry callback executes once across both stores.
   - Exactly one receipt has `replayed: false` and one has `replayed: true`.
   - Both receipts share the same `evidenceDigest` and terminal outcome.
5. After closing both retry pools, a third store instance reopens the database and calls
   `run` with the identical request and a callback that throws if invoked. It must
   return `replayed: true` with the committed `evidenceDigest` without executing the
   callback. A separate connection then confirms one `review_runs` row in `failed` /
   `incomplete`, one `review_execution_evidence` receipt, one matching `usage_events`
   entry via `inspectMockLedger` with `details.evidence_digest` equal to the committed
   digest, and an unchanged original `usage_reservations` row.

## Execution

The suite is gated by `DB_TESTS_REQUIRED=1` or `CTR_FIXTURE_TESTS=1` and requires an
owned disposable PostgreSQL installation:

```bash
CTR_FIXTURE_TESTS=1 pnpm exec vitest run apps/worker/test/mock-posting-rollback-retry.test.mjs --maxWorkers=1
```

Note: `apps/worker/vitest.config.ts` currently lists `.test.mjs` files explicitly and
does not include `test/mock-posting-rollback-retry.test.mjs` yet; running via the
package-scoped config requires registering it there or running from the repository root
as shown above.

This change leaves pricing, database schema and customer reservations unchanged.
Broader mock reservations and usage outside the fixed zero-cost developer fixture
remain open in #462 (`CTR-E14-F01-T01`).
