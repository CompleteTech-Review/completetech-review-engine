# Retry per-attempt minimum runtime

`assessRetryPerAttemptMinimumRuntime` and `compareRetryPerAttemptMinimumRuntime`
live in `packages/evidence/src/retry-per-attempt-minimum-runtime.ts` as
internal, offline `static_tool` helpers. They compare the usable execution
window left for each normalized retry attempt after reserving caller-declared
mandatory cleanup time against a caller-declared minimum useful execution
duration.

## Input contract

All durations and offsets reuse the existing retry validator unit: non-negative
safe integer milliseconds (`Ms`). Source coordinates reuse `RetryTimeSource`
(`{ repository, revision, path, line }`) with bounded identifier and relative
path validation.

Each schedule provides:

- `operationId`: unique bounded identifier within a batch or snapshot.
- `source` (optional): normalized source coordinate bound by the caller to the
  reviewed snapshot.
- `deadlineMs` (optional): absolute operation deadline measured from operation
  start.
- `minimumUsefulExecutionMs` (optional): minimum useful execution duration
  needed for an attempt to make useful progress.
- `mandatoryCleanupMs` (optional): mandatory cleanup time reserved from each
  attempt's effective window (`0` is permitted for zero cleanup).
- `attempts` (optional): up to 1,000 scheduled attempts, each with a unique
  1-based `attemptNumber`, optional `startOffsetMs`, optional
  `attemptTimeoutMs` (`undefined` means unknown; explicit `null` means no
  per-attempt timeout), and optional per-attempt `source`.

Malformed shapes, negative or non-integer durations, invalid identifiers or
source paths, duplicate operation or attempt IDs, sparse arrays, and batches
over 1,000 items are rejected with `invalid normalized input`. Caller inputs
are never mutated.

## Evaluation semantics

For an attempt with complete timing guarantees and source provenance:

- If `startOffsetMs >= deadlineMs`, the attempt does not start before expiry
  and is classified as `expired-before-start` (`startsBeforeExpiry: false`). It
  is excluded from `insufficientAttempts`.
- If `startOffsetMs < deadlineMs`, the attempt starts before expiry with
  `remainingDeadlineMs = deadlineMs - startOffsetMs`.
- `effectiveWindowMs` is `remainingDeadlineMs` when `attemptTimeoutMs === null`,
  or `min(attemptTimeoutMs, remainingDeadlineMs)` otherwise.
- `limitingBound` identifies whether `attempt-timeout`, `deadline`, or
  `attempt-timeout-and-deadline` (on a tie) caps `effectiveWindowMs`.
- `requiredWindowMs = minimumUsefulExecutionMs + mandatoryCleanupMs` (checked
  for safe integer overflow) and
  `usableExecutionMs = max(0, effectiveWindowMs - mandatoryCleanupMs)`.
- When `effectiveWindowMs < requiredWindowMs`, the attempt is `insufficient`
  with `shortfallMs = requiredWindowMs - effectiveWindowMs` (capturing both
  unmet cleanup and unmet useful work when cleanup itself exceeds the window).
- When `effectiveWindowMs === requiredWindowMs`, the attempt is `exact-fit`
  (`shortfallMs: 0`, `marginMs: 0`).
- When `effectiveWindowMs > requiredWindowMs`, the attempt is `fits`
  (`shortfallMs: 0`, `marginMs: effectiveWindowMs - requiredWindowMs`).

Missing timing guarantees, missing sources, mismatched repository/revision
identities between schedule and attempt sources, and unsafe integer sums yield
`unknown` rather than guessing defaults. In a schedule containing both proven
insufficient attempts and unknown attempts, `insufficientAttempts` still reports
the proven violations while `unknownAttemptNumbers` preserves the unknowns.

`compareRetryPerAttemptMinimumRuntime` compares two snapshots (`before`,
`after`) of one repository across distinct revisions. Matching operations by
`operationId` and attempts by `attemptNumber`, it reports attempts in `after`
that start before expiry with insufficient runtime and were previously absent,
fitting, exact-fit, or expired-before-start (`newlyInsufficient`), keeps
pre-existing shortfalls separate (`existingInsufficient`), and records
incomplete snapshots, unmatched operations, incompatible source paths, and
missing or overflowing timing guarantees under `unassessable` with
`status: 'inconclusive'`.

## Limitations

- Outputs are versioned `static_tool` observations (`1.0.0`) based strictly on
  caller-normalized inputs.
- The module does not inspect source files, infer provider or framework timeout
  defaults, estimate real response times, introduce or alter a retry policy, or
  execute live retries, drills, or load tests.
- The caller remains responsible for authenticating and binding operation IDs,
  offsets, timeouts, cleanup reserves, deadlines, and source coordinates to the
  reviewed snapshots.
- Shared package exports, specialist manifests, and sandbox wiring remain
  unchanged.
