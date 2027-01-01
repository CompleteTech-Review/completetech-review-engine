# Terminal mock outcomes in the developer ledger

The disposable PostgreSQL worker ledger suite exercises failed, incomplete and
cancelled terminal outcomes through the real review execution store. Each case
uses the seeded fixed developer tenant and its one-unit, zero-cost reservation,
with a deterministic callback that returns a valid terminal outcome. The checks
cover the stored run lifecycle, receipt reason and evidence digest, usage event
status and digest, and the association between the event, run and reservation.
Replaying the same request returns the committed receipt without running the
callback again or adding another event.

A committed cancellation is distinct from cancellation of the database
transaction. A terminal `cancelled` outcome can commit its receipt and event.
An aborted transaction leaves neither behind and can be retried. This suite does
not exercise broader tenant reservation contracts, settlement, refunds or
nonzero pricing; those remain outside the fixed developer fixture.

These cases require the owned disposable PostgreSQL fixture and run when
`CTR_FIXTURE_TESTS=1` or `DB_TESTS_REQUIRED=1` is set. They do not run as ordinary
offline worker unit tests. PostgreSQL trigger, transaction, RLS and ledger
behavior is verified only when the disposable database test actually runs; no
live billing or external service behavior is covered.

The worker test can opt into its owned PostgreSQL fixture with
`CTR_FIXTURE_TESTS=1 pnpm --filter @ctr/worker exec vitest run test/mock-ledger.test.mjs --maxWorkers=1`.
`DB_TESTS_REQUIRED=1` is the repository-wide required-database mode and needs
`DATABASE_URL`; it also enables the worker ledger test. The owned fixture creates
and tears down its own PostgreSQL instance and needs no external database URL.
The uncertain-commit case holds an advisory-lock barrier in an `AFTER INSERT`
usage trigger. A second connection confirms the pending usage is invisible;
after release, the commit succeeds while the caller deliberately drops the
successful reply, then a newly opened store replays the same evidence digest
without executing again. The paired rollback case raises after the insert,
verifies no receipt or usage is visible, then retries as a fresh execution.

The dropped reply is a simulated lost acknowledgment after a successful commit.
It is distinct from a database outage: the test does not sever a connection or
assert behavior when PostgreSQL is unavailable. In an actual outage, the caller
must treat the result as uncertain and retry through the execution store when
the database is reachable; the store's receipt lookup determines whether to
replay or execute.
