# Process-local fair batch reservation

`FairBatchCoordinator` (internal to `packages/queue/src/fair-batch-reservation.ts`)
closes the gap between the pure `planFairDispatchBatch` planner and in-flight
capacity reservation inside a single offline scheduler process.

## Contract

- **Serialized acquisition:** `acquireBatch(jobs, { maxJobs })` queues requests on
  an internal promise chain so selection and reservation run exclusively against
  the latest live global and endpoint counts. A rejected request fails only its
  own caller and does not block later requests.
- **Trusted inputs and duplicate rejection:** Callers must supply already eligible
  jobs with trusted tenant and endpoint identifiers. Priority ordering, tie
  breaking, endpoint eligibility, batch size bounds (1..1,000), and in-batch
  duplicate rejection are delegated to `planFairDispatchBatch`. Any job ID that
  is already active in the coordinator is rejected before planning or mutating
  state, even if that job would not fit in the requested batch.
- **Cursor updates:** The fairness cursor advances to the planner's returned
  cursor only when at least one job is successfully reserved. Empty acquisitions
  (for example, exhausted global or endpoint capacity) preserve the cursor.
- **Exactly-once release:** Each acquired reservation returns a handle with a
  `release()` method backed by per-reservation state. The first call decrements
  global and endpoint counts, removes the job ID from the active set, and returns
  `true`. Duplicate calls return `false` and have no effect, including if the same
  job ID was later re-acquired under a new reservation.
- **Defensive snapshots:** Limits are copied at construction and `capacity()`,
  `activeJobIds()`, and `metrics()` return fresh copies so caller mutations cannot
  corrupt internal state.
- **Comparison and metrics:** Each acquisition returns `capacityBefore`,
  `capacityAfter`, `cursorBefore`, and `cursor`, allowing callers and tests to
  compare committed batches directly against `planFairDispatchBatch` using the
  capacity actually available. Peak global and endpoint in-flight counts are
  recorded in `metrics()`.

## Verification

`packages/queue/test/fair-batch-reservation.test.ts` covers:

- Invalid limit and cursor rejection plus defensive copying.
- Concurrent `acquireBatch` requests serialized without over-subscription.
- Duplicate active ID and in-batch duplicate rejection with zero side effects and
  subsequent queue recovery.
- Cursor preservation on empty acquisitions.
- Partial completions, duplicate releases, and stale handles after ID reuse.
- A deterministic mixed-tenant fixture with a noisy tenant, a continuously
  eligible steady tenant, and intermittent small tenants across two endpoints
  (`primary` limit 3, `burst` limit 1, global limit 4). Every committed batch is
  compared against `planFairDispatchBatch` with the actual pre-batch capacity,
  peak in-flight counts are bounded (`global=4`, `primary=3`, `burst=1`), and
  maximum waiting opportunities for continuously eligible tenants are recorded
  (`noisy=2`, `steady=2`).

## Process-local limits and exclusions

- **Single process only:** Serialization lives in an in-memory promise chain and
  coordinates callers sharing one `FairBatchCoordinator` instance. It does not
  prevent over-subscription across separate processes, workers, or coordinator
  instances.
- **Not durable:** Reservations, active IDs, and the fairness cursor exist only in
  memory and are lost on restart.
- **Excluded scope:** Distributed locks, production queue or workflow admission
  integration, authorization of untrusted job identities, and live throughput or
  latency targets remain outside this change.

Revert `packages/queue/src/fair-batch-reservation.ts`, its test, this document,
and its changeset to roll back.
