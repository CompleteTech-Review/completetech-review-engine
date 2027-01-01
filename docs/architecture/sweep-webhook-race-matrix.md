# Sweep and webhook race matrix

`apps/worker/test/sweep-webhook-race-matrix.test.ts` exercises the existing
`createOpenPrSweep`, `createSweepRecoveryEnqueue`, `reviewRunProcessingKey`, and
`createSweepReporter` components together against a single in-memory atomic
recording admission fixture.

## What the matrix covers

The fixture scans two installations across paginated `installationPage` results.
Both installations intentionally share the same repository ID, pull number, and
initial head SHA while resolving to distinct `pullRequestId` and
`commitSnapshotId` values. Both the sweep adapter and the webhook path compute
processing keys with `reviewRunProcessingKey` from the same frozen snapshot
identity.

Explicit promise barriers place the competing webhook commit at three points in
the scan for the first installation's head:

1. **Before head lookup:** the webhook commits while the sweep is paused inside
   `openHeadPage`. The sweep resumes, reads the head, reuses the webhook's run
   for the first installation, and admits the second installation (`admitted: 1,
reused: 1, failed: 0`).
2. **Between lookup and admission:** the sweep resolves the pull request and
   pauses inside `resolveSnapshot`. The webhook commits before the sweep calls
   `admitOnce`. The sweep reuses the first installation's run and admits the
   second installation (`admitted: 1, reused: 1, failed: 0`).
3. **After sweep admission:** the sweep commits the first installation's head
   via `admitOnce` and pauses before continuing to the second installation. The
   webhook arrives, reuses the sweep's run without creating another handoff, and
   the sweep admits the second installation (`admitted: 2, reused: 0, failed: 0`).

For each race point, the test checks:

- Exactly one recorded handoff per processing key (`runs.size === 2`,
  `handoffs.length === 2` before advancing the SHA; `3` after advancing the
  first installation to a new SHA).
- Distinct processing keys across the two installations despite matching
  repository ID, pull number, and head SHA.
- Exact commit ordering and single `runId` reuse for the contested head.
- Exact `admitted`, `reused`, and `failed` totals on the initial race sweep, an
  unchanged repeat sweep (`admitted: 0, reused: 2, failed: 0`), and a new-SHA
  sweep (`admitted: 1, reused: 1, failed: 0`).
- Passing the actual `SweepResult` objects returned by the sweep into
  `createSweepReporter`: alerts fire only when two consecutive complete sweeps
  have positive `admitted` counts. Both a zero-miss sweep and an incomplete
  sweep (`failed: 1`) break the streak.
- Driving the same race and consecutive-miss flow through `sweep.schedule` with
  fake timers.

## Simulated commit boundary

The recording fixture models a single atomic in-memory check-and-insert keyed by
`reviewRunProcessingKey`, paired with a handoff array that appends only on
`status: 'admitted'`. This simulates the shared idempotency and single-handoff
contract between sweep recovery and webhook ingestion without starting any
service, introducing a new key scheme, or running database migrations.

This matrix does **not** prove:

- Live GitHub webhook delivery, delivery ordering, or retries.
- Real PostgreSQL transaction isolation, constraint enforcement, or durability
  across crashes.
- Durable Temporal workflow enqueue or crash recovery between commit and queue
  handoff.
- Multi-worker scheduling, distributed alert continuity, or production telemetry
  export.

Production activation still requires authoritative paginated inventory
discovery, real atomic admission with durable workflow handoff shared with
webhook processing, and configured scheduling and alerting verified against live
infrastructure.
