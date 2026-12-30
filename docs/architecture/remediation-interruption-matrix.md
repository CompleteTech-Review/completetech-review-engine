# Remediation interruption matrix

## Commit point

In `executeRemediationCycles` (`apps/worker/src/remediation-cycles.ts`), the
commit point is the completion of `store.append(record)`. Cancellation is
checked via `signal?.throwIfAborted()` at entry, after acquiring the lock, after
reading history, before each `verify` call, and **after** `store.append`
returns.

Because there is no cancellation check between `verify` returning and
`store.append`:

- If the caller aborts while `verify` is pending and the verifier **rejects** on
  cancellation, nothing is appended and replay starts at the same cycle number.
- If the caller aborts while `verify` is pending and the verifier still returns
  a valid observation, the observation is validated, appended (committed), and
  only then does `signal?.throwIfAborted()` throw. Replay observes the
  committed record.
- If the caller aborts while `store.append` is pending and the append commits,
  the record is durable before `signal?.throwIfAborted()` throws. Replay
  observes the committed record.
- If `store.append` rejects before committing (even if the signal was aborted
  while pending), the append error propagates, no record is stored, and replay
  retries that cycle number.

In every interruption path, `store.withLock` unwinds through its `finally` block
so the lock is released.

## Matrix covered by tests

`apps/worker/test/remediation-interruption-matrix.test.ts` complements queued
waiter tests (`remediation-cycles.test.ts`) and lost acknowledgement tests
(`remediation-commit-recovery.test.ts`) using a deferred verifier, an injected
in-memory locked store, and no real timers:

| Interruption point                  | Verifier / append behavior                 | Committed record                              | Lock state           | Fresh-caller replay                                  |
| ----------------------------------- | ------------------------------------------ | --------------------------------------------- | -------------------- | ---------------------------------------------------- |
| Pending `verify`                    | Verifier rejects on `signal` abort         | None                                          | Released             | Re-runs cycle 1                                      |
| Pending `verify`                    | Verifier returns valid `unresolved`        | Cycle 1 (`unresolved`) with evidence refs     | Released             | Resumes at cycle 2, completes at cap                 |
| Pending `verify`                    | Verifier returns valid `resolved`          | Cycle 1 (`resolved`) with evidence refs       | Released             | Returns `resolved` (1) without calling `verify`      |
| Pending `append`                    | Append commits valid `unresolved`          | Cycle 1 (`unresolved`) with evidence refs     | Released             | Resumes at cycle 2                                   |
| Pending `append`                    | Append commits valid `resolved`            | Cycle 1 (`resolved`) with evidence refs       | Released             | Returns `resolved` (1) without calling `verify`      |
| Pending `append`                    | Append rejects after abort                 | None                                          | Released             | Re-runs cycle 1                                      |
| Pending `verify` at cap             | Verifier returns valid `unresolved` at cap | Final cycle (`unresolved`) with evidence refs | Released             | Returns `incomplete` at cap without calling `verify` |
| Pending `verify` with queued caller | First caller aborts, returns `unresolved`  | Cycle 1 (`unresolved`) with evidence refs     | Handed off to waiter | Queued caller resumes at cycle 2                     |

## Boundaries and open decisions

These tests exercise the in-process `executeRemediationCycles` helper only. They
do not wire Temporal, a durable transactional store, cross-worker locking, or
external side effects. They make no spend decisions and do not resolve owner
decisions on which automated verification operation may repeat, its run-level
verification and spend caps, or whether side effects are allowed before a cycle
is recorded.
