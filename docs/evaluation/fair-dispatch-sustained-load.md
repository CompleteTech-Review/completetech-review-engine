# Fair dispatch sustained load exercise

This offline deterministic exercise drives `selectFairDispatch` in a bounded
mixed-tenant loop that removes selected jobs, reserves global and endpoint
capacity, simulates completions, continuously replenishes a noisy tenant, and
carries the cursor across every decision (including saturated and empty ones).

Unlike the fixed-backlog test in `packages/queue/test/fair-dispatch.test.ts`,
which re-offers the same 1,000-job backlog without removing jobs or reserving
capacity, this fixture tracks real queue mutations and in-flight reservations in
memory over 60 dispatch ticks followed by a completion drain.

## Fixture shape

- **Capacity:** global limit `4`, endpoint `primary` limit `3`, endpoint `burst`
  limit `1`.
- **Endpoint saturation and recovery:** one synthetic in-flight reservation
  (`burst-hold-0`, tracked separately from workload tenants as `endpointHoldReleases`)
  holds `burst` at `1/1` from tick `0` through tick `17` and completes at tick `18`.
- **Continuously eligible tenants (on `primary`):**
  - `noisy`: replenished every dispatch tick to at least `12` queued jobs
    (alternating priorities `0` and `1`), duration `4` ticks.
  - `steady`: replenished every dispatch tick to at least `4` queued jobs
    (priority `0`), duration `4` ticks.
- **Intermittent tenants:**
  - `beta` (on `primary`, duration `4` ticks): 2 jobs at ticks `6`, `20`, `34`,
    and `48` (8 jobs total).
  - `gamma` (on `primary`, duration `4` ticks): 1 job at ticks `10`, `24`, and
    `38` (3 jobs total).
  - `delta` (on `burst`, duration `3` ticks): 2 jobs at tick `4` (while `burst`
    is saturated) and 1 job at tick `28` (after recovery) (3 jobs total).
- **Wait definition:** for each tenant with an eligible job (global capacity
  available and at least one queued job targeting an endpoint with free capacity),
  its wait streak counts how many eligible dispatch opportunities pass without
  selecting that tenant before its next selection. Any remaining wait streak at
  the end of the dispatch phase is folded into `maxWaitOpportunities`. Ticks where
  `delta`'s endpoint is full are tracked as `endpointSaturationTicks`, not as
  eligible wait.

## Reproducible command

```bash
pnpm --filter @ctr/queue exec vitest run test/fair-dispatch-sustained-load.test.ts --maxWorkers=1
```

## Recorded results

Running the bounded fixture twice inside the test produced deeply identical
outputs (`secondRun` equals `firstRun`), with zero duplicate selections, zero
remaining in-flight jobs after drain (`drainEndTick: 63`), strict relative
round-robin alternation between `noisy` and `steady`, and full capacity
compliance after every tick and reservation:

| Metric                         | Value |
| ------------------------------ | ----: |
| `totalDecisions`               |    60 |
| `eligibleDecisions`            |    48 |
| `globalSaturationDecisions`    |     4 |
| `emptyWithGlobalRoomDecisions` |     8 |
| `endpointSaturationTicks`      |    16 |
| `firstDeltaDispatchTick`       |    19 |
| `drainEndTick`                 |    63 |
| `duplicateSelections`          |     0 |
| `endpointHoldReleases`         |     1 |

| Tenant   | Completed jobs | Worst wait (eligible opportunities) |
| -------- | -------------: | ----------------------------------: |
| `beta`   |              8 |                                   3 |
| `delta`  |              3 |                                   1 |
| `gamma`  |              3 |                                   2 |
| `noisy`  |             17 |                                   3 |
| `steady` |             17 |                                   3 |

## Checks asserted

- Two independent runs of the fixture return deeply identical results.
- Zero duplicate job IDs are selected.
- `0 <= global.inFlight <= 4`, `0 <= primary.inFlight <= 3`,
  `0 <= burst.inFlight <= 1`, and global in-flight equals the sum of endpoint
  in-flight counts before and after every reservation and completion.
- During global saturation (`4` calls) and empty-with-global-room decisions (`8`
  calls), `selectFairDispatch` returns no job and preserves the cursor.
- `delta` is never dispatched while `burst` is held full (first dispatched at
  tick `19`, after `burst-hold-0` releases at tick `18`), and all `3` of its
  jobs complete.
- All intermittent arrivals (`beta`: 8, `gamma`: 3, `delta`: 3) complete with
  zero queued jobs remaining.
- Continuously eligible tenants (`noisy` and `steady`) strictly alternate
  relative to each other, with equal completion counts (`17` each).

## Scope and limits

- This is an offline, single-process, in-memory exercise around
  `selectFairDispatch`. It does not measure elapsed time, throughput, or latency.
- It does not exercise hosted queues, database-backed admission, Temporal
  workflows, distributed locking, or concurrent callers sharing stale snapshots.
- It does not establish production concurrency targets or durable cross-process
  fairness guarantees. Those remain open pending the workflow runtime supplying
  authoritative queue and capacity state (#722) and a durable mixed-tenant load
  run at target concurrency (#723, #854).
