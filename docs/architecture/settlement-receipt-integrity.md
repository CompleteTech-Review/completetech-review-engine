# Settlement receipt integrity

The worker treats the database settlement result as an offline receipt that must be
complete before a superseded run can be reported settled. A receipt is a dense array
with one row per reservation identity. Reservation IDs must be nonempty and distinct;
every row must have a nonempty settlement ID and a supported action. `settled` rows
must have status `settled`. `already_closed` rows may report a closed status, but a
closed reservation without a settlement ID remains pending for reconciliation. An
empty array is valid when the run has no reservations.

The coordinator snapshots each accepted row before caching it and returns fresh row
copies to callers. This prevents mutation by an adapter or caller from changing the
cached settlement decision. Incomplete or malformed receipts remain pending and can
be retried after cancellation has been requested and all stale calls have drained.
Concurrent retries share one in-process attempt. Verification still must confirm
the exact stale run, completed usage, and valid cancellation outcome before settlement
is requested.

This contract validates the adapter response in the worker; it does not change the
database query or posting rules. The coordinator is process-local, so callers remain
responsible for durable retry scheduling and reconciliation across restarts. No live
database or provider integration is claimed by the offline tests.
