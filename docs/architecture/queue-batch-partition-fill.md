# Offline queue batch partition fill

`reviewQueueBatchPartitionFill` is an internal offline evidence helper that extends the single-queue batch fill model (`packages/evidence/src/queue-batch-fill-time.ts`) to deterministic round-robin partition routing. It is not exported from `@ctr/evidence` and registers no new tools.

## Model

Each queue record declares:

- Identity and source attribution: `scope` (max 512 chars), `name` (max 512 chars), `revision` (max 256 chars), and `location` (`file` max 1,024 chars and optional positive safe integer `line`). Duplicate `(scope, name, revision)` identities are rejected.
- Assumed routing schedule: unique `partitions` (1 to 1,000), bounded `routingCycle` (1 to 1,000 entries, each declared in `partitions`), and `startPosition` (`0 <= startPosition < routingCycle.length`).
- Optional timing parameters: positive safe integer `minimumBatchSize`, positive safe integer `arrivalIntervalMilliseconds`, and non-negative safe integer `flushTimeoutMilliseconds`. If any of these is omitted, the observation is `incomplete-settings`.

The configured routing cycle is rotated by `startPosition` to form the explicit `effectiveCycle` of length `L`. Global messages arrive at `0, interval, 2 * interval, ...` and are routed to `effectiveCycle[k % L]`. For each partition with cycle positions `P` (`c = P.length`):

- If `c === 0`, the partition is classified as `absent-from-cycle` with zero arrivals.
- Otherwise, its first arrival is at `P[0] * interval`. Using `BigInt` cycle arithmetic for `m = minimumBatchSize - 1`, its `minimumBatchSize`-th arrival occurs at global index `floor(m / c) * L + P[m % c]`. The duration from its first arrival to that full batch is compared against the per-partition flush timeout (`batch-before-timeout`, `timeout-before-batch`, or `tie`).
- Arrivals strictly before the per-partition timeout (`duration < timeout`) are counted with cycle division so large batch sizes and timeouts never require iteration or lose precision beyond `Number.MAX_SAFE_INTEGER`.

The observation also computes the aggregate single-queue fill result and explicitly flags `aggregate-feasible-partition-timeout` when aggregate fill completes before the timeout while at least one partition times out. Every observation carries `evidenceLevel: 'model_inferred'`, echoes the explicit `routingSchedule`, and sorts deterministically by `(scope, name, revision)` with partitions sorted by name.

## Limitations

- Models only a caller-declared deterministic round-robin schedule and steady interarrival interval; it does not model hash-key skew, bursty traffic, dynamic consumer rebalancing, or broker jitter.
- Does not parse manifests, inspect live queues, execute tools, or claim runtime measurements.
- Input attribution (`scope`, `name`, `revision`, `location`) and schedule assumptions remain the caller's responsibility.
- Public package exports and tool registries are unchanged.

## Rollback

Remove `packages/evidence/src/queue-batch-partition-fill.ts`, `packages/evidence/test/queue-batch-partition-fill.test.ts`, `docs/architecture/queue-batch-partition-fill.md`, and `.changeset/queue-batch-partition-fill.md`. No migrations, runtime flags, or public exports depend on this helper.
