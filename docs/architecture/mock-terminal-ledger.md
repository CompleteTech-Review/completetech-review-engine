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
