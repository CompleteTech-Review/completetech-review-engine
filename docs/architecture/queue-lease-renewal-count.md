# Offline queue lease renewal count

`reviewQueueLeaseRenewalCount` compares caller-declared processing horizons with a finite visibility-renewal schedule for each retained consumer. Inputs identify the queue and revision, the consumer source location, initial visibility, renewal interval, replacement visibility, maximum successful renewal count, work horizon, and expiration boundary semantics. Durations are normalized non-negative safe integer milliseconds, and the interval must be positive.

Renewal instants are scheduled at each multiple of the interval from processing start. A renewal replaces the remaining lease beginning at its instant, so the next scheduled renewal must occur before or at that replacement lease's expiration. The first renewal must likewise occur before or at initial visibility expiration. `expirationBoundary` is `covered` or `expired` to resolve a tie; `unknown` yields an inconclusive observation if a renewal, or the processing horizon, ties expiration. Renewal counts use exact `bigint` arithmetic and constant-time division rather than iterating over the declared count.

The result reports the maximum configured lease coverage implied by the supplied schedule and any portion of the declared work horizon beyond it. That is newly lost configured coverage only; it does not predict redelivery or establish broker behavior. Inputs are caller-supplied assumptions, results carry `model_inferred` evidence, and the helper makes no broker calls or execution changes.

Focused behavior is covered by `packages/evidence/test/queue-lease-renewal-count.test.ts`.
