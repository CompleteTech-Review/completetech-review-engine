# Open pull request recovery sweep

The offline coordinator in `apps/worker/src/open-pr-sweep.ts` periodically iterates
trusted installation and open-head inventories and calls a durable admission port.
It avoids overlapping sweeps within one coordinator, isolates individual failures,
and reports incomplete inventory or admission as failures for a later retry. The
caller supplies the interval; there is no selected production cadence. Scheduling
starts after the first interval and stopping it does not cancel an in-flight sweep.

`schedule(intervalMs, report, onReportError)` requires both callbacks. If `report`
throws or rejects, the scheduler passes the same sweep result and error to
`onReportError`. The caller can surface the error or retry delivery of that
result. Scheduled ticks are skipped while a sweep or its report and fallback are
in flight; see [sweep-report-serialization.md](sweep-report-serialization.md). If `onReportError` throws
or rejects, the scheduler emits a fixed diagnostic to stderr without including
the callback errors or sweep data. Later sweeps continue even if the diagnostic
fails.

The existing single-head helper in `packages/db/src/open-pr-head-recovery.ts`
checks snapshot tenant, installation, PR and head bindings and uses the same
processing key as webhook admissions. Its tests demonstrate reuse with a synthetic
atomic admission port. This does not itself enqueue a workflow.

The coordinator is not connected to a production scheduler or inventory. Before
activation, an operator and implementer must provide authoritative, paginated
installation/repository/open-PR discovery, current access and draft checks, and a
crash-safe enqueue implementation using the same atomic snapshot/run admission and
workflow handoff as webhook processing. Inventory and admission errors must remain
retryable; a run record alone does not prove that a workflow was enqueued. Multiple
processes may sweep concurrently, so correctness must come from durable shared
idempotency, not the local overlap guard. Live GitHub and infrastructure behavior
remain unverified.

`createSweepReporter` in `@ctr/observability` can be passed as the scheduler's
`report` callback with runtime measurements and an alert delivery callback. Each
complete result records the number of newly admitted heads in the existing
`ctr.recovery.sweep.missed_pull_requests` histogram, including zero; reused heads
are not counted. Any failed inventory or admission makes the count incomplete,
so no count is exported for that sweep and it breaks the consecutive sequence.
Two successive complete positive results invoke the alert callback for the second
and each subsequent positive result. Invalid results also break continuity. The
reporter updates its state before asynchronous alert delivery, so overlapping
reports do not reorder its decisions. A rejected alert is propagated to the
scheduler's `onReportError`; retrying the whole report would count it twice, so
that handler should retry delivery separately. Metric exporter failures are handled
by runtime telemetry health, not by the alert callback.

`apps/worker/test/open-pr-recovery-sequence.test.ts` runs the coordinator and
public reporter together under fake timers. Its in-memory admission map uses
`reviewRunProcessingKey()` and is preloaded as if a webhook had admitted one
head; it also races webhook admission with a sweep while that PR advances to a
new head. The controlled sequence checks per-head atomic reuse, counts from new
admissions only, an incomplete inventory reset, a reuse-only reset, two positive
sweeps, actual alert calls and a rejected alert handed to `onReportError` once
without replaying the report. It does not use real timers, a database, external
inventory or scheduler activation.

This adapter is process-local, starts with no prior sweep, and does not deduplicate
or coordinate across processes. It requires one ordered reporting stream and must
not be used to assert continuity across restarts, missed reports or competing
schedulers. The histogram aggregates samples, so its sum and count alone cannot
reconstruct individual sweeps. The callback is a delivery seam, not a configured
alarm or notification service. An implementer must wire it to the actual scheduler,
telemetry and reliable alert routing, and establish durable ordered continuity for
production; the operating owner must select cadence and destinations and verify
live exports and notification delivery. Until then neither acceptance criterion is
proven in production.
