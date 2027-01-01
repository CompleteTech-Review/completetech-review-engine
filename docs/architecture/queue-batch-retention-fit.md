# Offline queue batch retention fit

`reviewQueueBatchRetentionFit` compares one caller-normalized queue batching
retention snapshot with the declared processing bound for each consumer sharing
the same scope and revision. The queue supplies retention, an explicit maximum
remaining linger, and either a known oldest-message age at batch opening or an
explicit `unknown` state. Each consumer supplies a declared processing bound or
an explicit `missing` state. Consumer names must be unique within the joined
scope and revision; mismatched scopes and revisions are rejected. The consumer
list is bounded to `QUEUE_BATCH_RETENTION_FIT_MAX_ENTRIES` (`1000`) entries.

## Supported subset

Durations use non-negative safe integer values and the explicit units
`milliseconds`, `seconds`, or `minutes`. Each duration is converted to
milliseconds with exact `bigint` arithmetic, and computed durations are returned
as decimal strings so large inputs never lose precision. Inputs are validated
strictly for exact keys, supported units (checked via `Object.hasOwn`),
non-empty bounded strings, and positive line numbers when provided.

For each consumer with a known oldest-message age and processing bound where the
message is not already expired at batch opening:

- `remainingRetentionMilliseconds = retention - oldestMessageAgeAtOpen`
- `ageAfterLinger = oldestMessageAgeAtOpen + maxRemainingLinger`
- `completionAge = ageAfterLinger + processingBound`

Exact expiry (`completionAge === retention`) fits with `slackMilliseconds: "0"`.
A zero linger represents immediate batch dispatch. When `completionAge >
retention`, the observation is reported as `possible-expiry` with
`exhaustionStage` set to `'linger'` if `ageAfterLinger > retention`, otherwise
`'processing'`.

Observations are sorted deterministically by consumer name using code-point
order so reordered consumer arrays produce identical output. When any pair
reports `possible-expiry`, `firstExhaustedWindow` highlights the first newly
exhausted retention window in that canonical order.

## Evidence level and exclusions

All results are internal, offline, and capped at `model_inferred`. Unknown ages,
missing processing bounds, and already-expired messages at batch opening have
distinct outcome codes and are never treated as zero or merged with newly
exhausted windows.

This helper does not model redelivery, throughput, broker defaults, visibility
timeouts, sandbox execution, policy changes, or live integrations. A
`possible-expiry` or `already-expired` result reflects caller-supplied bounds
only and does not claim observed message loss or broker deletion.

Focused behavior is covered by
`packages/evidence/test/queue-batch-retention-fit.test.ts`.
