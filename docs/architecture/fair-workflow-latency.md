# Fair dispatch time to first mock review

Run the bounded local experiment with:

```bash
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/fair-workflow-latency.test.ts
```

The test plans each launch with the queue package's `planFairDispatchBatch`,
then sends that job through the pinned Fast workflow document and the worker's
`dispatchWorkflowNode`. Its synthetic tenants share a one-slot endpoint while a
second one-slot endpoint remains eligible. Deterministic review delays include
one handler failure. The caller reserves global and endpoint capacity for active
runs and releases both reservations on success or failure, then dispatches again
with the returned tenant cursor.

The recorded first-review latency begins at enqueue and ends when the pinned
`targeted-review` node succeeds. Per-tenant p50 and p95 values exclude failed
reviews; the failure count, unfinished run count, tenant cursor, and peak global
and endpoint occupancy are reported separately. The assertions establish
continued tenant progress, respected capacity, release after failure, cursor
continuity, and recovery of queued work after the saturated endpoint frees a
slot.

This is a small in-process simulation with synthetic handlers and no Temporal,
provider calls, distributed reservation, or production traffic. It demonstrates
local scheduling behavior and timing accounting only. It does not establish a
production target, throughput limit, or time-to-first-review SLO; representative
load, infrastructure contention, and an owner-approved target remain open.
