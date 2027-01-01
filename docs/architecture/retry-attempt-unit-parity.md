# Retry attempt unit parity

`@ctr/evidence` includes an offline helper `checkRetryAttemptUnitParity` to
check consistency when a caller-normalized retry policy supplies both
`total_attempts` (including the initial call) and `retries_after_initial`
(retries after the initial call).

## Scope and matching

Observations are grouped strictly by the tuple
`(repository, revision, path, policyId, operationId, policyRevision)`. Counts
supplied in different scopes are never compared against each other. Within one
scope, observations from different lines in the same file are matched and all
unique source locations are preserved in deterministic sorted order.

## Outcomes

- `consistent` (`aligned`): both semantics are explicitly supplied with a
  single value each and `totalAttempts === retriesAfterInitial + 1` (including
  `totalAttempts = 1` with `retriesAfterInitial = 0`).
- `contradiction` (`attempt-retry-mismatch`): both semantics are explicitly
  supplied and `totalAttempts !== retriesAfterInitial + 1` (for example
  `totalAttempts = 3` and `retriesAfterInitial = 3`, or `totalAttempts = 0`
  and `retriesAfterInitial = 0`). Such a disagreement can invalidate the
  assumptions used by `assessRetryTimeEnvelopes`.
- `inconclusive`: emitted when a unit is `unknown` (`ambiguous-unit`), a count
  is omitted (`missing-count`), multiple distinct counts share the same unit in
  one scope (`conflicting-same-unit`), or `retriesAfterInitial + 1` overflows
  safe integer arithmetic (`unsafe-arithmetic`).

When a scope supplies only one known unit with valid counts, no parity finding
is emitted.

## Assumptions and limitations

- All inputs are caller-normalized observations bound by the caller to the
  reviewed snapshot. This helper performs no external reads and does not parse
  source files.
- Inputs are capped at 1,000 observations and validated strictly with the same
  identifier, path and line rules as neighboring retry modules. Malformed inputs
  throw `Error('invalid normalized input')`.
- No automatic correction is performed and no default retry limit is assumed.
- Findings are advisory (`advisory: true`) at the `static_tool` evidence level
  and do not attest that runtime code, tests, drills or load tests ran.
- The helper is internal to `@ctr/evidence` and does not alter shared exports,
  manifests or UI.
