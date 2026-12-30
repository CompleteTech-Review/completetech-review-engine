# Worker overlapping measurement check

`apps/worker/test/worker-overlapping-measurements.test.ts` starts one worker
runtime telemetry instance with explicit `local_reference` configuration and
exports to a test-owned HTTP receiver bound to IPv4 loopback. The execution store
seam holds two confirmed calls at separate completion points. The test completes
the second call first, completes the first afterward, then replays a receipt. It
also aborts one confirmed call while a separate call succeeds.

The receiver assertions check that the fixed execution counter and duration
histogram carry the receipt-derived outcomes and matching observation counts,
that each execution has one `ctr.review.execution` span, and that caller canaries
do not occur in exported request headers or bodies. The test awaits telemetry
shutdown and closes the local receiver in `finally`.

This is local runtime telemetry evidence using controlled promises and a loopback
collector. It does not establish production collector behavior, deployment
configuration, worker fleet behavior, or SLO performance. Instruments, labels,
deployment configuration, and SLOs are unchanged.
