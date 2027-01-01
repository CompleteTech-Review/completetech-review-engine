# Cache observation coverage

The internal helper `measureCacheObservationCoverage` in
`packages/provider-runtime/src/cache-observation-coverage.ts` compares an
independently supplied bounded list of completed invocation IDs for a single
run with the final usage observations accepted by
`reduceRunCacheObservations`.

## Input contract

Callers supply a single object containing only:

- `runId`: bounded (1–256 character), trimmed, non-empty string without control
  characters identifying the run.
- `completedInvocationIds`: array of at most `MAX_COMPLETED_INVOCATIONS`
  (currently `MAX_RUN_CACHE_OBSERVATIONS`, 1024) bounded, trimmed invocation ID
  strings without control characters. Repeated entries are deduplicated and
  counted in `duplicateCompletedInvocationCount`; lists exceeding the bound are
  rejected even when duplicates are present.
- `observations`: array passed directly to `reduceRunCacheObservations`, which
  enforces its own bounds, allowed fields (no message text, prompts, or stream
  frames), token validation, safe-integer totals, single-run consistency,
  identical replay deduplication, and conflicting duplicate rejection.

If `observations` is non-empty and its `runId` differs from the input `runId`,
`CacheObservationCoverageError` with code `mixed_run` is thrown. If any
accepted observation references an `invocationId` absent from
`completedInvocationIds`, `CacheObservationCoverageError` with code
`unexpected_invocation` is thrown. Errors raised by
`reduceRunCacheObservations` (`RunCacheObservationError`) propagate unchanged.

## Returned counts

The returned `CacheObservationCoverageSummary` separates:

- `completedInvocationCount`: unique IDs in `completedInvocationIds`
- `duplicateCompletedInvocationCount`: repeated entries removed from the
  inventory
- `observedInvocationCount`: unique completed invocations with an accepted final
  usage observation
- `missingObservationCount`: completed invocations without an accepted final
  usage observation (`completedInvocationCount - observedInvocationCount`)
- `replayedObservationCount`: identical observation replays accepted once
- `positiveCacheReadCount`, `zeroCacheReadCount`, and
  `unreportedCacheReadCount`: breakdown of observed invocations by cache read
  reporting state
- `reportedCacheCreationCount` and `unreportedCacheCreationCount`: breakdown
  of observed invocations by cache creation reporting state
- `inputTokens`, `outputTokens`, `cacheReadInputTokens`, and
  `cacheCreationInputTokens`: safe-integer sums over observed invocations only

Out-of-order completions are handled identically because inventory comparison is
set-based.

## Limits

- This helper is internal to `@ctr/provider-runtime` and offline-only. It is not
  exported from `src/index.ts`.
- It does not select a cache hit-rate denominator, compute a hit rate or ratio,
  log prompts or message content, or enable provider telemetry.
- Token totals reflect only the subset of completed invocations that produced
  an accepted final usage record; `missingObservationCount > 0` means the run
  is partially observed and must not be treated as complete.
- `unreportedCacheReadCount > 0` means observed invocations omitted
  `cache_read_input_tokens` (including creation-only usage); those invocations
  must not be treated as explicit zero reads or cache misses.
- Correctness depends on the caller supplying a complete and authoritative
  `completedInvocationIds` inventory for the run.
- Deciding which authorized PR context may be sent as a shared cacheable prefix
  and choosing the per-run cache-hit metric remain owner decisions.
