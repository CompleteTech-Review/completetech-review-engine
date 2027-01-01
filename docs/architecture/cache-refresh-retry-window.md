# Cache refresh retry windows

`reviewCacheRefreshRetryWindows` compares caller-normalized cache policy revisions offline. Each cache key class includes its source location and either disabled refresh or a resolved refresh policy with effective refresh lead, stale allowance, bounded duration for every attempt, and one explicit consecutive backoff between adjacent attempts.

The available interval is the effective refresh lead plus stale allowance. Attempt durations and backoffs are sequential worst-case bounds. The first retry is the second attempt: its finish time includes the initial attempt and the first backoff. A retry finishing exactly at the interval boundary fits; a later finish is reported as `retry-outside-window` with the retry ordinal and decimal-string time. BigInt arithmetic avoids precision loss when adding safe integer inputs.

Unresolved policy, missing durations or backoffs, and an unbounded wait produce `unknown`. Disabled refresh is reported separately. Revision comparisons include only cache key classes present on both adjacent revisions; changes to the outcome include both source locations. Results use `model_inferred` evidence and state assumptions because policy facts are caller supplied. This does not measure latency, predict refresh success, change cache behavior, or define global retry policy. In particular, the effective lead and stale allowance are assumed additive, and supplied bounds are assumed to cover the sequential schedule.

Focused behavior is covered by `packages/evidence/test/cache-refresh-retry-window.test.ts`.
