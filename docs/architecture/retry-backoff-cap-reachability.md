# Offline retry backoff cap reachability

`evaluateRetryBackoffCapReachability` and `compareRetryBackoffCapReachability` live in `packages/evidence/src/retry-backoff-cap-reachability.ts` as internal, offline configuration evidence helpers (`evidenceLevel: 'static_tool'`).

## Scope and semantics

- Call counting includes the initial attempt: `maxAttempts = 1` means zero retries (`no-retries`), and `retryCount = maxAttempts - 1`.
- Retry indices are 1-based after the initial call. Retry `1` uses `initialDelay`; each subsequent retry multiplies by `multiplier` and saturates at `maxDelay`.
- Arithmetic uses exact bounded `BigInt` math and stops as soon as the cap is reached or a step bound is hit (`1,000` steps for integer multipliers, `512` for fractional multipliers with up to `9` decimal digits). This handles very large `maxAttempts` values (such as `Number.MAX_SAFE_INTEGER`) without unbounded iteration.
- Handled cases:
  - `multiplier === 1`: immediately capped when `initialDelay === maxDelay`, otherwise `constant-below-cap`.
  - Immediately capped schedule (`initialDelay === maxDelay`, `retryCount >= 1`): `reachable` with `firstCappedRetryIndex: 1`.
  - Equality on the final retry: `reachable` with `firstCappedRetryIndex === retryCount`.
  - Zero `initialDelay` below a positive cap: `zero-initial-delay` (unreachable).
  - No retries (`maxAttempts === 1`): `no-retries`.
  - Any jitter value other than `'none'`: `inconclusive` (`indeterminate-jitter`).
- `compareRetryBackoffCapReachability` matches stable policy identities in sorted code-unit order across complete `before`/`after` inventories (bounded to `1,000` policies per side). It emits `cap-became-unreachable` when a formerly reachable cap becomes `unreachable` or `no-retries`, preserving `beforeSource`, `afterSource`, `beforeFirstCappedRetryIndex`, `beforeLastActualDelay`, and `afterLastActualDelay` (when retries remain).

## Limits

- Inputs must be normalized by the caller; this helper does not inspect source files, resolve defaults, convert units, or contact external systems.
- Results are static configuration evidence only. They do not impose a preferred backoff policy and do not claim runtime retries, load tests, or drills ran.
- No package exports are changed.
