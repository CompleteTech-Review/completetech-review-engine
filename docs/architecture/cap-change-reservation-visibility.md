# Cap change visibility to reservations

`configureSpendCaps` updates an account and writes its audit event in one
transaction. Reservation admission takes a conflicting lock on that account, so
an admission that reaches the account while an edit is uncommitted waits. After
the edit commits, the admission uses the new daily, monthly and per run bounds;
after rollback, it uses the prior bounds. A different tenant's admission and
headroom are independent of the held edit.

The owned PostgreSQL fixture in
`packages/db/test/cap-change-reservation-visibility.pg.test.ts` coordinates the
edit and admission with transaction barriers and confirms the wait through
`pg_blocking_pids`. It checks a reservation exactly at all three edited bounds,
the next over-boundary refusal, the cap audit's old and new values, and
`readSpendHeadroom`/`evaluateSpendGate` for an existing reservation before and
after each outcome. The fixture uses synthetic administrator authorization and
the real reservation function. It does not exercise live grants or paid
execution, and it introduces no migration or cap policy.
