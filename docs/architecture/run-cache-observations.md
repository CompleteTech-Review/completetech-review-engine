# Run cache observations reducer

The internal helper `reduceRunCacheObservations` in
`packages/provider-runtime/src/run-cache-observations.ts` aggregates final usage
from a bounded list of completed protocol responses for a single run. Each entry
carries trusted `runId` and `invocationId` strings with `usage` and optional
`cacheUsage` only; message text, prompts, and intermediate stream frames are
rejected.

The reducer sums `inputTokens`, `outputTokens`, known `cacheReadInputTokens`,
and known `cacheCreationInputTokens` separately using safe integer checks. It
tracks `positiveCacheReadCount`, `zeroCacheReadCount`, and
`unreportedCacheReadCount` separately (along with reported and unreported cache
creation counts). Identical replays for an `invocationId` count once and
increment `replayedCount`. Lists above `MAX_RUN_CACHE_OBSERVATIONS`, mixed run
identities, conflicting duplicates (including reported zero versus unreported
fields), cache component sums exceeding `usage.inputTokens`, invalid counts or
identities, unexpected fields, and overflowing totals are rejected with
`RunCacheObservationError`.

## Interpretation limits

Incomplete reporting limits what can be inferred from a run summary:

- `unreportedCacheReadCount > 0` means some invocations did not report
  `cache_read_input_tokens`. Those invocations are excluded from both
  `positiveCacheReadCount` and `zeroCacheReadCount`, so missing observations
  must not be treated as cache misses or zero reads.
- `cacheReadInputTokens` and `cacheCreationInputTokens` reflect only the subset
  of invocations that reported each component.
- Reported cache reads and creations across a run are bounded observations over
  the supplied final responses; they do not prove that callers shared an
  admitted prompt prefix or that live routes enable prompt caching.

This helper is internal and offline-only. It leaves the cache hit rate
denominator, telemetry publication, prompt selection, public `ProviderUsage`,
and billing unchanged.
