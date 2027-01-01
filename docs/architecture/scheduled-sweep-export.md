# Scheduled open PR sweep export verification

`apps/worker/test/scheduled-sweep-export.test.ts` connects the real worker
`createOpenPrSweep` scheduler with all three paged inventory readers
(`installationPage`, `repositoryPage`, and `openHeadPage`), controlled
`enqueue` outcomes, `createSweepReporter` from `@ctr/observability`, and real
`local_reference` worker telemetry exporting OTLP over loopback HTTP.

## What this proves

This offline integration test closes the gap between
`apps/worker/test/scheduled-miss-reporting.test.ts` (which substitutes the
measurement sink and does not export OTLP) and
`packages/observability/test/runtime.test.ts` (which injects synthetic sweep
reports directly into `createSweepReporter`).

Specifically, it proves the following end-to-end process-local handoffs:

1. **Paged scheduler to reporter**: `createOpenPrSweep.schedule` reads
   multi-page open-head inventory, aggregates `admitted`, `reused`, and `failed`
   counts, and hands each result sequentially to `createSweepReporter`.
2. **Reporter to real worker telemetry**: `createSweepReporter` emits
   complete sweep counts (including zero) to the real `local_reference`
   `runtime.measurements` recorder, and omits incomplete sweeps when a later
   page fails.
3. **Worker telemetry to loopback OTLP collector**: flushing between sweeps
   exports `ctr.recovery.sweep.missed_pull_requests` under scope `ctr-runtime`
   with unit `{pull_request}`, empty attributes, explicit bucket bounds, and
   exact cumulative `count`, `sum`, and bucket counts after each observation.
4. **Consecutive-positive streak and alert handoff**: a failed later page and
   a complete zero sweep each reset the in-memory streak. The alert callback
   fires on the second and subsequent consecutive positive complete sweeps,
   posts `{ missedPullRequests }` to a local loopback recording receiver, and
   awaits its HTTP acknowledgement.
5. **Cardinality / canary hygiene**: tenant, installation, repository, and head
   SHA canary values never appear in exported OTLP payloads or alert payloads.
6. **Failure handling and teardown**: when the loopback alert receiver rejects
   delivery (HTTP 503), the scheduler delivers the result and error to
   `onReportError` without losing the already-recorded metric sample. Stopping
   the interval, shutting down runtime telemetry, and closing both loopback
   listeners run in `finally` blocks even on failure.

## What this does not prove

Production scheduling, metric definitions, and notification configuration are
unchanged. This test uses synthetic paged inventory, controlled `enqueue`
outcomes, fake interval timers (with real loopback HTTP and OTLP flush timers),
and an ephemeral local alert receiver. It does not prove live GitHub API
pagination, durable database/queue admission idempotency, real OTLP collector
infrastructure, production alert routing or paging destinations, cross-process
streak coordination, or continuity across worker restarts.
