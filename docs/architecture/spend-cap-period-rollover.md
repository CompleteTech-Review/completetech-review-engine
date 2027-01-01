# Spend cap period rollover replay

`packages/db/test/spend-cap-period-rollover.test.ts` is a focused PostgreSQL replay
for UTC daily and monthly spend cap boundaries. It uses the owned disposable
PostgreSQL fixture and applies the repository migrations. Enable it with
`CTR_FIXTURE_TESTS=1`; it does not use an ambient `DATABASE_URL`.

The replay assigns four reservations controlled historical accounting anchors:
one millisecond before and exactly at a mid-month UTC day boundary, and one
millisecond before and exactly at a UTC month boundary. It checks the half-open
windows through `readSpendHeadroom` and compares the results with independent
integer sums. At the mid-month boundary, daily usage resets while monthly usage
still includes reservations from earlier days in that month. The historical
anchors are fixture edits in the disposable schema; the named admission timestamp
and transition triggers are restored in `finally`.

For current admissions, separate transactions set UTC and widely separated session
time zones before calling `reserve_usage`. Reservations exactly at the daily cap
are admitted, a one-micro overage is refused, and the headroom snapshot is checked
against a separately accumulated integer ledger and `evaluateSpendGate`. The replay
then settles one reservation after recording less than its reserve, confirms that
the closed reservation counts actual usage and that the remaining reservation
limit still applies, and confirms a same-amount reservation under another tenant
does not affect admission.

This is evidence for the PostgreSQL functions and the runtime headroom adapter in
an owned local fixture. It does not exercise a production clock at the exact live
boundary, worker paid-call dispatch, an external provider, or concurrent calls.
Those remain outside this replay. Current admissions use the real database clock;
only historical headroom anchors are fixed. A skipped suite is not PostgreSQL
evidence.
