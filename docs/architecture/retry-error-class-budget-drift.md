# Retry error-class budget drift

`compareRetryErrorClassBudgetDrift` compares remaining retry allowances for
stable error classes across paired caller-normalized policies under the same
caller-supplied completed-attempt count. It identifies classes that previously
had at least one retry available and now have none.

## Normalization and calculation

Each error-class allowance must declare an explicit convention:

- `total-attempts`: total executions including the initial attempt. Must be a
  safe integer `>= 1`. Normalized `maxRetries` is `value - 1`.
- `retry-count`: retries allowed after the initial attempt. Must be a safe
  integer `>= 0` and `< Number.MAX_SAFE_INTEGER` so `maxTotalAttempts`
  (`value + 1`) remains a safe integer.

`completedAttempts` must be a non-negative safe integer. The initial attempt
consumes no retries, and each subsequent completed attempt consumes one retry:

```text
retriesConsumed = completedAttempts > 0 ? completedAttempts - 1 : 0
remainingRetries = max(0, maxRetries - retriesConsumed)
```

Under this normalization, a zero-retry allowance (`retry-count: 0` or
`total-attempts: 1`) always has `remainingRetries: 0`, and equivalent
`total-attempts` and `retry-count` declarations produce identical remaining
budgets.

## Outcomes

For each matched `(repository, policyId, errorClass)`:

- `exhausted` (`exhausted-after-consumption`): both entries are `retryable`,
  `before.remainingRetries > 0`, and `after.remainingRetries === 0`.
- `already-exhausted` (`already-exhausted`): both entries are `retryable`, and
  both `before.remainingRetries` and `after.remainingRetries` are `0`.
- `reduced` (`reduced-with-room`): both entries are `retryable`, and
  `0 < after.remainingRetries < before.remainingRetries`.
- `increased` (`increased-allowance`): both entries are `retryable`, and
  `after.remainingRetries > before.remainingRetries`.
- `unchanged` (`equivalent-allowance`): both entries are `retryable`, and
  remaining retry counts are equal.
- `inconclusive`: emitted without reinterpreting retryability when an error
  class is unmatched (`unmatched-error-class`), classification is missing or
  `unknown` (`missing-classification`), classification changed between paired
  policies (`classification-changed`), both entries are `terminal`
  (`terminal-classification`), or an allowance is omitted (`missing-allowance`).

Diagnostics and the filtered `exhausted` list are ordered deterministically by
`(repository, policyId, errorClass)`. Inputs are bounded to 1,000 pairs and
1,000 error classes per policy. Mismatched `(repository, policyId)` or source
repository identities, duplicate pair or error-class identities, sparse arrays,
malformed identifiers or paths, and unsafe counts throw a generic
`invalid normalized input` error. Caller inputs are not mutated, and source
coordinates are copied with only `repository`, `revision`, `path`, and `line`.

## Evidence and limits

Results carry `evidenceLevel: 'static_tool'` and the validator's version. This
helper is an offline calculation over caller-normalized records. It does not
inspect policy files, verify that records are bound to reviewed revisions,
schedule work, execute retries, reinterpret retryability, or enforce runtime
limits. It is internal to `@ctr/evidence` and does not change public exports,
tool execution, or blocking policy. No test, drill, load test, or live system
result is claimed.
