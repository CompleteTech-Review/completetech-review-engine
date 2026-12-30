# Offline nested retry amplification check

`checkNestedRetryAmplification` evaluates an explicitly supplied chain of
`RetryPolicyRecord` layers against a caller-declared `totalAttemptBudget` without
reading source files, modifying backoff calculations, or executing retry policies.

## Contract

- `maxAttempts` follows `RetryPolicyRecord`: it is the **total** number of attempts
  including the initial call. A single-attempt layer (`maxAttempts: 1`) contributes
  a multiplier of `1`. `null` denotes an unbounded retry limit.
- `totalAttemptBudget` must be a positive safe integer.
- The chain is capped at 1,000 layers. Sparse arrays, malformed shapes, invalid
  source coordinates, and non-boolean `retriesWholeNextOperation` flags throw
  `invalid normalized input`.
- Every layer source is sanitized to `{ repository, revision, path, line }`; extra
  fields are never echoed.

## Bound chains and overflow-safe arithmetic

A chain is considered **fully bound** only when:

1. At least one layer is supplied.
2. Every layer includes a valid source coordinate and all sources share the same
   `repository` and `revision`.
3. Every non-final layer explicitly sets `retriesWholeNextOperation: true`.
4. Every layer supplies a valid finite `maxAttempts` (positive safe integer) or
   `null` (unbounded).

For a fully bound finite chain, cumulative attempt limits are multiplied using
`BigInt` arithmetic so arbitrarily large finite limits cannot overflow IEEE 754
numbers. Exact equality (`maxPossibleAttempts === totalAttemptBudget`) is reported
as `within-budget`.

When the cumulative product exceeds the budget, the result status is
`potential-excess`, `firstExceedingLayerIndex` identifies the zero-based index of
the first layer whose cumulative product exceeds the budget, and a `budget-exceeded`
diagnostic records the source chain up to that layer and the exact decimal string
values. Messages describe the possibility that attempts _may_ exceed the budget and
never claim excess attempts occurred at runtime.

For a fully bound chain containing an unbounded (`null`) layer, the checker emits
`unbounded-retry`, sets `maxPossibleAttempts` to `null`, reports `potential-excess`,
and reports the first unbounded layer as `firstExceedingLayerIndex` unless a finite
prefix already exceeds the budget. In that case it also emits `budget-exceeded` for
the first finite layer whose cumulative product exceeds the budget, including the
finite source prefix and exact product, and reports that earlier layer index.

## Incomplete or mixed chains

Missing sources, mixed repositories or revisions (`mixed-identity`), missing attempt
limits (`unknown`), invalid attempt limits (`invalid-attempt-limit`), unresolved
nesting on non-final layers (`unknown`), and empty chains (`unknown`) never produce
a `within-budget` result. They return `status: 'indeterminate'` with
`maxPossibleAttempts: null` and `firstExceedingLayerIndex: null`.

## Evidence and scope

All outputs carry `evidenceLevel: 'static_tool'` and the checker's own version
constant (`NESTED_RETRY_AMPLIFICATION_VERSION`). Inputs are never mutated.

This helper is offline and standalone. It is not wired into the package entry
point, tool-pack sandbox, manifest, UI, or production retry paths. It does not
inspect backoff durations, execute fault injection, load tests, or drills, and makes
no final review, severity, or approval decision.
