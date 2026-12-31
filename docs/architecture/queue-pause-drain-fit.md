# Offline queue pause drain fit

`reviewQueuePauseDrainFit` extends the immediate comparison in `reviewQueueRetentionDrainFit` with a declared pause. It accepts the same normalized snapshot and immediate capacity record plus a pause record containing the same queue scope, name and revision, a duration in milliseconds, a constant arrival rate and a post-resume service rate. Scope and revision mismatches are rejected. All durations and rates are caller-supplied; no broker or load test is used.

The immediate baseline is evaluated by `reviewQueueRetentionDrainFit`. A zero-duration pause uses that baseline's net drain rate and produces the same outcome and drain projection. For a positive pause, remaining oldest-message lifetime is reduced by the pause duration. Arrivals during the pause are `ceil(arrivalRateMessagesPerSecond * pauseMilliseconds / 1000)` messages, rounding fractional messages up so the estimate accounts for the whole message. The post-resume net drain rate is service rate minus arrival rate. If it is zero or negative, no finite full-drain time is estimated and the result reports an unbounded projected shortfall.

Drain time is rounded up to the next millisecond: `ceil(backlogAfterPauseMessages * 1000 / netDrainMessagesPerSecond)`. Arithmetic uses `bigint` after validating safe integer inputs, and projected integer quantities are returned as decimal strings. The pause shortfall is compared with the immediate baseline shortfall; `pauseIntroducedShortfallMilliseconds` reports only the additional shortfall attributable to the paused projection. Unknown oldest age and an already-expired baseline age remain distinct outcomes.

All estimates carry `model_inferred` evidence. They do not establish broker deletion, observed loss, actual throughput or runtime capacity. A projected shortfall is conditional on the supplied constant rates and normalized snapshot.

Focused behavior is covered by `packages/evidence/test/queue-pause-drain-fit.test.ts`.
