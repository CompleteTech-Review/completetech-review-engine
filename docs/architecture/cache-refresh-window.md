# Offline cache refresh window review

`reviewCacheRefreshWindow` checks whether a caller-normalized ahead-of-expiry refresh schedule and maximum refresh duration fit inside a cache entry's explicit finite lifetime, keyed by both `environment` and `resource` using the same identity conventions as `reviewCacheExpiry`.

## Input assumptions

- Callers normalize raw vendor configuration before calling this helper.
- Inputs are supplied in three bounded arrays (up to `1000` entries each): `expiries`, `schedules`, and `durations`.
- Finite durations use positive safe integers (`>= 1`) with an explicit unit: `'ms'`, `'s'`, `'m'`, or `'h'`.
- All finite durations are converted to exact integer milliseconds with `BigInt` before comparison; converted values above `Number.MAX_SAFE_INTEGER` milliseconds are rejected.
- Zero, negative, fractional, non-finite, non-numeric, and overflowing durations, unsupported units, unexpected keys, invalid identities (`^[A-Za-z0-9][A-Za-z0-9_.:-]*$`, max length `128`), invalid source coordinates (non-empty file up to `1024` chars, optional positive safe integer line), and oversized arrays throw a constant error (`invalid normalized cache refresh window input`) without echoing raw configuration values.
- Explicit non-finite states are `{ state: 'disabled' }` (expiry only) and `{ state: 'unknown' }` (expiry, schedule, or duration).

## Comparison and diagnostics

- Entries are grouped independently by `(environment, resource)` so identical resource names in different environments do not collide.
- Duplicate entries for the same `(environment, resource)` are deduplicated by normalized millisecond signature while retaining all source locations; differing normalized values emit `conflicting-expiries`, `conflicting-schedules`, or `conflicting-durations`.
- Missing counterparts emit `missing-expiry`, `missing-schedule`, or `missing-duration` without choosing a default refresh interval.
- An explicitly disabled expiry emits `expiry-disabled` rather than treating disabled expiry as zero.
- Any `unknown` expiry, schedule, or duration emits `timing-unavailable`.
- For finite inputs, `completionMs = refreshAfterMs + maxRefreshDurationMs` is computed with exact `BigInt` arithmetic:
  - `refreshAfterMs > expiryMs` emits `refresh-starts-after-expiry`.
  - `completionMs >= expiryMs` (including exact equality and starting at the expiry boundary) emits `refresh-reaches-boundary`.
  - `completionMs < expiryMs` emits `positive-headroom` with `headroomMs = expiryMs - completionMs`.
  - When `completionMs` exceeds `Number.MAX_SAFE_INTEGER`, comparison still runs accurately and `completionMs` is omitted from the output rather than rounded.
- Output observations and source lists are deterministically sorted and carry `evidenceLevel: 'model_inferred'`.

## Limits

This is an internal, offline helper with no shared package export, tool execution, policy change, or CI verification claim. It reports static configuration observations and does not predict actual cache misses, model jitter/clock skew/lock contention/retries, parse vendor files, choose default refresh intervals, or authenticate caller-supplied inputs.
