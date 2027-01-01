# Offline cache invalidation refill race review

`reviewCacheInvalidationRefillRace` inspects caller-normalized cache event timelines and declared fill policies for potential stale refills that complete after an invalidation of a newer committed write on the same cache, partition, and key. It returns deterministic version `1.0.0` observations with `evidenceLevel: 'model_inferred'`.

## Ordering assumptions

- Events are never ordered by input array position; reordering records produces identical output.
- Ordering between two events is established solely by explicit `sequence` values when both events provide `sequence` and the values differ.
- When either event omits `sequence`, ordering falls back to explicit `timestampMs` only if both events provide `timestampMs` and the values differ.
- Equal `sequence` values, equal `timestampMs` values without distinguishing `sequence` evidence, or missing ordering fields produce `tied-events` rather than guessing an order.

## Classification

- Each fill attempt is correlated by `(cache, partition, key, fillId)` across `read-miss`, `origin-read`, and `fill`. Incomplete or out-of-order fill lifecycles emit `incomplete-trace`.
- Unrelated keys do not interact.
- When a fill lacks matching same-partition `write-commit` or `invalidation` events but such events exist on the same `(cache, key)` in a different partition, the observation is reported as `different-partitions`.
- Only strictly newer committed writes (`write.version > fill.version`) paired with a matching invalidation (`invalidation.version === undefined || invalidation.version === write.version`) satisfy the race window:
  - `origin-read < invalidation`,
  - `write-commit < invalidation`, and
  - `invalidation < fill`.
- Equal versions emit `version-equal`; writes older than the fill emit `no-newer-write`; strictly ordered non-overlapping traces (for example, a fill that finishes before invalidation) emit `ordered-safe`.
- When a stale refill ordering is established, declared policy determines the outcome:
  - `allow-stale` emits `potential-stale-refill`.
  - `version-guarded` emits `guarded-rejection`.
  - `unknown` emits `policy-unknown`.
  - A missing partition policy emits `missing-policy`.
- Source coordinates for participating events and policies are deduplicated and sorted deterministically.

## Limits

This is an internal, offline helper with no cache execution, network access, policy mutation, or traffic inference. It does not parse vendor configurations, run load tests, verify that caller-supplied timelines are complete or authentic, or prove that a race occurred in production. Inputs are bounded to `1000` policies and `1000` events with strict schema and identity validation; invalid inputs throw a constant error without echoing raw values.
