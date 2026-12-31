# Offline cache expiry concentration review

`reviewCacheExpiryConcentration` identifies synchronized cache expiry bursts that per-entry TTL checks can miss. For each independent `(environment, resource)` cache, it evaluates complete caller-normalized cohorts sharing a single `timeOrigin` and computes the peak number of keys expiring within any half-open sliding window `[start, start + windowSeconds)`.

## Input assumptions

- Callers supply a complete normalized cohort snapshot with:
  - `timeOrigin`: a non-empty string (at most 128 characters) identifying the common origin shared by every cohort instant in the call.
  - `windowSeconds`: a positive safe integer (`>= 1`) specifying the half-open sliding window width in seconds.
  - `capacity`: a positive safe integer (`>= 1`) specifying the maximum number of keys allowed to expire within a single window.
  - `cohorts`: an array of at most 1000 cohort entries.
- Each cohort entry specifies:
  - `environment` and `resource`: bounded identities (at most 128 characters) matching `/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/`.
  - `timing`: either `{ state: 'instant', offsetSeconds }` with a non-negative safe integer (`>= 0`) offset from `timeOrigin`, or `{ state: 'unknown' }`.
  - `keyCount`: a positive safe integer (`>= 1`) representing how many keys expire in that cohort.
  - `source`: `{ file, line? }` with a non-empty `file` (at most 1024 characters) and optional positive safe integer `line`.
- TTL-only fields and raw cache keys are rejected as unexpected keys so synchronization is never inferred from equal TTLs alone and cache keys are never exposed.
- Invalid types, non-integer or out-of-range numbers, aggregate key-count or window-end safe-integer overflow, unexpected keys, invalid coordinates, invalid identities, and arrays exceeding 1000 entries throw a constant error (`invalid normalized cache expiry concentration input`) without echoing raw input values.

## Window evaluation and diagnostics

- Cohorts are grouped independently by `JSON.stringify([environment, resource])` so identical resource names across environments and composite delimiter names (such as `prod:us` / `sessions` vs `prod` / `us:sessions`) never collide.
- If any cohort for a cache has `{ state: 'unknown' }`, the helper emits `timing-unknown` with all cache sources and no peak count or witness.
- Otherwise, simultaneous expirations at the same `offsetSeconds` are summed, and a two-pointer sliding window checks `[start, start + windowSeconds)` using `offset - start < windowSeconds` so bursts crossing fixed bucket boundaries are detected while exact right-endpoint instants (`start + windowSeconds`) are excluded.
- When `peakKeyCount > capacity`, the helper emits `capacity-exceeded` with a deterministic witness covering the earliest peak window (`windowStartOffsetSeconds`, `windowEndOffsetSeconds`, `peakKeyCount`, `cohortCount`, and sorted `sources`). Peaks at or below `capacity` emit no observation.
- Output observations and source lists are deterministically sorted and carry `evidenceLevel: 'model_inferred'`.

## Limits

This is an internal, offline helper with no shared package export, tool execution, or CI verification claim. It does not parse vendor configuration or live cache state, authenticate caller-supplied cohorts or time origins, measure actual miss rates or origin load, or verify whether cohorts are truly complete.
