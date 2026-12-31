# Offline cache refresh expiry overlap review

`reviewCacheRefreshExpiryOverlap` reviews caller-normalized periodic cache refresh schedules against an explicit `horizonSeconds` window. It computes the first uncovered half-open time interval `[startSeconds, endSeconds)` per `(environment, cache, key)` in constant time per key, independently of horizon size.

## Input assumptions

- Callers normalize raw vendor configuration before calling this helper.
- All durations are integer `seconds`.
  - `horizonSeconds`, `refresh.intervalSeconds`, and finite `refresh.ttl.seconds` must be positive safe integers (`>= 1`).
  - `refresh.offsetSeconds`, `refresh.completionDelaySeconds`, and finite `initialExpiry.seconds` must be non-negative safe integers (`>= 0`). Zero `initialExpiry` represents an unpopulated or already-expired key at `t = 0`.
- Absent TTL is explicit (`{ state: 'absent' }`) for both `initialExpiry` and `refresh.ttl`, so no default or infinite lifetime is assumed.
- Refreshes are assumed to execute on time and succeed, resetting the key's TTL to `refresh.ttl.seconds` upon completion at `offsetSeconds + k * intervalSeconds + completionDelaySeconds`.
- Invalid durations, unexpected keys, invalid identifiers or source coordinates, and arrays larger than 1000 entries throw a constant error (`invalid normalized cache refresh schedule input`) without echoing raw configuration values.

## Gap model and diagnostics

- Keys are grouped independently by `(environment, cache, key)` so different offsets inside the same cache do not collide and identical schedules from multiple sources are deduplicated with sorted sources.
- Conflicting schedules for the same `(environment, cache, key)` emit `conflicting-schedules`.
- Schedules with `completionDelaySeconds > intervalSeconds` emit `overlapping-refresh-unsupported`. A delay equal to the interval is treated as non-overlapping half-open handoff.
- An absent `initialExpiry` or absent `refresh.ttl` emits `absent-ttl`.
- For supported finite schedules, intermediate sums use `BigInt` so large horizons up to `Number.MAX_SAFE_INTEGER` never overflow or trigger iteration:
  - If `initialExpiry >= horizonSeconds`, the horizon is covered and no observation is emitted.
  - If `firstCompletion > initialExpiry`, the first gap is a `cold-start-gap` spanning `[initialExpiry, min(firstCompletion, horizonSeconds))`.
  - If `firstCompletion === initialExpiry`, handoff is exact with no cold-start gap.
  - Otherwise, refresh `0` resets expiry to `firstCompletion + ttl`. If that reaches `horizonSeconds`, no gap occurs inside the horizon. If `ttl < interval`, the first gap is a `recurring-gap` spanning `[firstCompletion + ttl, min(firstCompletion + interval, horizonSeconds))`.
- Output observations and source lists are deterministically sorted and carry `evidenceLevel: 'model_inferred'`.

## Limits

This is an internal, offline helper with no shared package export, tool execution, or CI verification claim. It does not model stale-while-revalidate serving, actual request traffic, runtime hit rates, failed or jittered refreshes, or overlapping in-flight refreshes.
