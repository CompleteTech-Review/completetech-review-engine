# Retry chain deadline fit

`packages/evidence/src/retry-chain-deadline-fit.ts` provides an internal,
offline static check (`assessRetryChainDeadlineFits`) that compares a nested
child retry schedule against its parent's single-attempt timeout window.

## Why this exists

Existing retry helpers answer separate questions:

- `checkNestedRetryAmplification` multiplies attempt counts across layers to
  flag attempt amplification.
- `assessRetryTimeEnvelopes` checks whether a single retry schedule fits inside
  its own local deadline.

Neither check shows **which child attempt** first fails to start or finish
inside the enclosing parent attempt window, or whether an inter-attempt delay
consumes the remaining window before the next child attempt can run.

## Supported subset

Each input pair contains an explicit caller-supplied `parent` and `child`
record:

- `source`: sanitized `{ repository, revision, path, line }` coordinates. Both
  parent and child must share the same `repository` and `revision`.
- `parent.callId`, `parent.childCallId`, and `child.callId`: validated
  identifiers. `parent.childCallId` must equal `child.callId`.
- `parent.perAttemptMs`: the enclosing single-attempt timeout window (ms).
- `child.totalAttempts`, `child.perAttemptMs`, and `child.retryDelayBoundsMs`:
  total child attempts (including the initial attempt), maximum time per child
  attempt (ms), and exactly `totalAttempts - 1` maximum inter-attempt delays
  (ms).
- Optional `child.deadlineMs` and optional parent schedule fields
  (`totalAttempts`, `retryDelayBoundsMs`, `deadlineMs`), all validated by
  reusing `assessRetryTimeEnvelopes`.

## Outcomes

All outputs carry `evidenceLevel: 'static_tool'` and
`validatorVersion: RETRY_CHAIN_DEADLINE_FIT_VERSION`.

- `fits`: worst-case child duration is strictly less than `parent.perAttemptMs`.
- `exact-fit`: worst-case child duration equals `parent.perAttemptMs`
  (`remainingMs: 0`).
- `exceeds`: worst-case child duration exceeds `parent.perAttemptMs`.
  `firstExceedingAttempt` identifies the one-based child attempt number, whether
  it failed to `start` (including when an inter-attempt delay consumes the
  entire remainder) or `finish`, its `startMs`, `finishMs`, `remainingBeforeStartMs`,
  `delayConsumedRemainder`, and `excessMs`.
- `unknown`: returned with a reason (`missing-evidence`,
  `mismatched-identity`, `mismatched-call-identity`,
  `inconsistent-attempt-count`, or `unsafe-arithmetic`).

When `parent.totalAttempts` is supplied and greater than `1`,
`repeatedParentAttempts` is `true` and `maxTotalChildAttempts` reports the
overflow-safe `BigInt` product as a decimal string, without conflating repeated
parent attempts with the single-attempt window.

## Input bounds and limits

- Maximum batch size and delay array length: `1000`.
- Sparse arrays, malformed shapes, invalid identifiers, and invalid source
  coordinates throw `invalid normalized input`.
- Inputs are never mutated and extra fields on source objects are not echoed.
- **Excluded**: jitter estimates, runtime policy or timeout changes, live
  execution, package exports (`packages/evidence/src/index.ts`), and policy or
  UI wiring.
- This check uses caller-supplied normalized records and synthetic fixtures
  only. It does not claim runtime behavior, tests, drills, or load tests ran.
