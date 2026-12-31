# Queue redrive retention fit

`@ctr/evidence` provides an internal, offline helper
`assessQueueRedriveRetentionFit` in
`packages/evidence/src/queue-redrive-retention-fit.ts` for comparing
caller-normalized retry and redrive timing against a source queue's retention
window.

## Evaluation contract

- Each policy represents one independent queue with caller-supplied source
  attribution (`repository`, `revision`, `path`, `line`), explicit attempt
  semantics (`total-attempts-including-initial` or `retries-after-initial`),
  explicit clock semantics (`overlapping` or `sequential`), retention window in
  milliseconds, per-attempt mandatory processing and visibility waits, and
  intervening retry delays (`totalAttempts - 1` entries).
- For `overlapping` clock semantics, each attempt consumes
  `max(processingWaitMs, visibilityWaitMs)` so overlapping waits are never
  double counted. When `delayOverlapsVisibility` is true, the step to the next
  attempt consumes `max(processingWaitMs, visibilityWaitMs, interveningDelayMs)`.
- For `sequential` clock semantics, each attempt consumes
  `processingWaitMs + visibilityWaitMs`, followed by the intervening delay when
  another attempt follows.
- Unspecified or unknown clock or attempt semantics produce `inconclusive`
  checks rather than guessing defaults.
- The earliest possible redrive time is compared against `retentionMs`. When
  `earliestRedriveMs >= retentionMs` (including exact expiry with zero
  headroom), the check reports `consumes-retention` and identifies the first
  unreachable 1-indexed attempt. Otherwise it reports `fits` with measured
  headroom.
- Calculations use `BigInt` internally and mark values exceeding
  `Number.MAX_SAFE_INTEGER` as `inconclusive` (`unsafe-arithmetic`).
- Inputs are bounded to 1,000 policies and 1,000 attempts per policy; malformed
  structural inputs throw `invalid normalized input`. Caller inputs are not
  mutated, source coordinates are copied, and checks are sorted
  deterministically.

## Limits and non-claims

- Every result carries `evidenceLevel: 'model_inferred'`.
- No broker defaults, dead-letter queue topology, queue delivery execution, or
  live system behavior is assumed or verified.
- The module is standalone and internal; it is not added to package exports,
  external tools, or publication workflows.
