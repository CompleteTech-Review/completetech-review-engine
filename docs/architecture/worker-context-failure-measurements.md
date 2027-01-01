# Worker context failure measurement evidence

The existing `createMockReviewExecutor` path validates the persisted trusted
binding before calling `beginSafeExecution`, starts one measurement before shared
context acquisition, and finishes it in the execution `finally` block. Its safe
handle makes completion idempotent and catches a measurement handle that throws.
Context acquisition failures happen before `store.run`, so they cannot produce a
review receipt. The current outcome projection already maps caller cancellation to
`cancelled`, ordinary loader and deadline errors to `failed`, and a completed
receipt to `completed`.

`apps/worker/test/worker-context-failure-measurements.test.ts` exercises those
boundaries with deferred context loads and controlled timers. It checks cancellation,
loader rejection, a deadline followed by a late resolution, successful retry,
rejected trusted binding, disabled measurements, and a throwing measurement handle.
The tests observe exactly one finish for each admitted attempt and no finish for a
rejected binding. They also confirm that failed loads do not call the review store
and that the measurement sink does not change failure or retry results.

This is offline unit evidence at the mocked store seam. It does not prove a
PostgreSQL transaction, deployed worker behavior, collector delivery, production
availability, or SLO compliance.
