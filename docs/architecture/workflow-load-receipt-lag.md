# Bounded workflow load with separated receipt lag

Run the bounded local experiment with:

```bash
pnpm --filter @ctr/worker exec vitest run --maxWorkers=1 test/workflow-load-receipt-lag.test.ts
```

Following [fair-workflow-latency.md](fair-workflow-latency.md), the test runs
an identical seven-job synthetic workload through the pinned Fast workflow
document (`docs/examples/workflow-fast-v1.json`) using `planFairDispatchBatch`,
`dispatchWorkflowNode`, fake timers, and local handlers. Synthetic review
receipts are scheduled independently via fake timers after mock execution
completes, then summarized with `summarizeFirstReviewCohort` from
`@ctr/observability` over window `[0, 100)` with cutoff `asOfMs = 100` and
inclusive deadline `deadlineMs = 40`.

## Edge cases included in both scenarios

- Duplicate and retried receipts: `a-1` emits two receipts at its earliest
  receipt time and one retry `15 ms` later; the cohort uses the earliest
  observed receipt once.
- Inclusive deadline boundary: durations equal to `40 ms` are not counted as
  late (`b-1` in Scenario A; `a-2`, `b-1`, and `c-1` in Scenario B).
- Failed work: `b-2` fails at `15 ms` with no receipt, counted in `failed` and
  in `late` because its age at cutoff (`100 ms`) exceeds `40 ms`.
- Completed mock review with no receipt: `c-2` finishes mock execution with no
  synthetic receipt, counted in `pending` and `late` at cutoff.
- Admission still pending at cutoff: `d-1` is admitted at `90 ms`, completes at
  `110 ms`, and is counted in `pending` (not `late`, since age `10 ms <= 40 ms`).

## Comparison and hand-calculated expectations

All percentiles use the nearest-rank method. Queue delay covers all seven
admissions; mock execution and admission-to-mock-review cover the five mock
reviews completed by cutoff; cohort percentiles cover the four runs with
observed receipts by cutoff.

| Measure                                                       | Scenario A: constrained dispatch slot | Scenario B: delayed receipt delivery |
| ------------------------------------------------------------- | ------------------------------------- | ------------------------------------ |
| Capacity limits (global / shared / secondary)                 | `2 / 1 / 1`                           | `6 / 4 / 2`                          |
| Scheduled receipt lag after mock review                       | `0 ms`                                | `30 ms`                              |
| Peak concurrency (global / shared / secondary)                | `2 / 1 / 1`                           | `6 / 4 / 2`                          |
| Queue delay p50 / p95 (7 admissions)                          | `15 ms / 40 ms`                       | `0 ms / 0 ms`                        |
| Mock execution p50 / p95 (5 finished by cutoff)               | `10 ms / 20 ms`                       | `10 ms / 20 ms`                      |
| Admission-to-mock-review p50 / p95 (5 finished)               | `30 ms / 50 ms`                       | `10 ms / 20 ms`                      |
| Receipt lag above mock completion (4 observed)                | `0 ms`                                | `30 ms`                              |
| Cohort `size / completed / pending / failed / late`           | `7 / 4 / 2 / 1 / 3`                   | `7 / 4 / 2 / 1 / 3`                  |
| Cohort `p50Ms / p95Ms` (4 receipts by cutoff)                 | `30 ms / 50 ms`                       | `40 ms / 50 ms`                      |
| Outstanding at cutoff (`inFlight / queued / awaitingReceipt`) | `1 / 0 / 1`                           | `1 / 0 / 1`                          |

## Which simulated bottleneck changes each measure

- **Constrained dispatch slot (Scenario A)** raises **queue delay**
  (`0 ms -> 15 ms` p50, `0 ms -> 40 ms` p95), lowers **peak concurrency**
  (`6 -> 2` global, `4 -> 1` shared, `2 -> 1` secondary), and raises
  **admission-to-mock-review** (`10 ms -> 30 ms` p50, `20 ms -> 50 ms` p95).
  With zero receipt lag, cohort latency mirrors admission-to-mock-review.
- **Delayed receipt delivery (Scenario B)** leaves **queue delay** (`0 ms`),
  **peak concurrency** (`6 / 4 / 2`), and **admission-to-mock-review**
  (`10 ms / 20 ms`) unchanged, while raising **receipt lag** (`0 ms -> 30 ms`)
  and **cohort time-to-first-review** (`10 ms -> 40 ms` p50, `20 ms -> 50 ms`
  p95 relative to mock completion).
- **Mock execution time** is identical across both scenarios (`10 ms / 20 ms`)
  because neither bottleneck alters handler duration.

## Scope and limits

This is an offline in-process simulation with fake timers, synthetic handlers,
and synthetic receipt scheduling. There is no real queue, Temporal worker,
GitHub publisher, durable receipt store, or production telemetry. It does not
assert a target capacity or claim compliance with any production SLO.
