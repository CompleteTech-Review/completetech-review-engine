# Remediation cap replay matrix

`executeRemediationCycles` enforces the tighter of the pinned `re_review` node's
`config.maxIterations` (`1` to `3`, validated by `WorkflowNodeSchema`) and the
optional `verificationCap` (safe integer `>= 1`). Across replayed runs, each
persisted cycle record must form a contiguous 1-based history bound to the same
run and node configuration with no records after a `resolved` outcome.

`apps/worker/test/remediation-cap-replay-matrix.test.ts` exercises this contract
with a locked in-memory `CycleStore` that clones records and tracks every lock
acquisition, list, verification and append:

- **Relative limit matrix:** `maxIterations` values `1`, `2` and `3` paired with
  `verificationCap` unset, tighter, equal and looser than `maxIterations`.
- **Exhausted and last-attempt resolution replay:** For each limit pairing and
  every feasible prefix (`0..effectiveLimit`), the resumed outcome, verified
  cycle numbers, appended records and combined stored records match
  uninterrupted execution.
- **Early-resolved histories:** Histories resolving before the effective limit
  are replayed across every feasible prefix, including replaying the completed
  resolved history with zero extra verifications or appends.
- **Tightened cap after persisted progress:** When a valid persisted history for
  the same `maxIterations` already exceeds a lower replay `verificationCap`,
  execution returns the recorded cycle count (`incomplete` or `resolved`) with
  no further verification or append.
- **Malformed histories:** Histories that skip a cycle, duplicate a cycle,
  continue past resolution or exceed `maxIterations` throw
  `Invalid cycle history` before any verification or append, leaving stored
  records untouched.
- **Invalid caps and node limits:** Invalid `verificationCap` values (`0`, `-1`,
  `1.5`, `NaN`, `±Infinity`, `2^53`) throw `Invalid verification cap`, and
  invalid `maxIterations` values (`0`, `4`, `1.5`) fail schema parsing, each
  before locking, listing, verifying or appending.
- **Serialized concurrent replay:** Concurrent calls resuming from a persisted
  prefix serialize inside the per-instance lock and verify each remaining cycle
  once.

No policy, storage, executor implementation or worker startup code is changed.

## Limits of local evidence

This suite verifies the in-process contract against an in-memory store with a
single-instance FIFO lock and a synthetic verifier. It does not cover durable
transactional persistence, crash recovery or power-loss durability, cross-worker
or multi-process locking, authorization or admission checks, live Temporal
workflow replay, or database/S3 integration tests. Owner decisions remain open
on which automated verification operation may repeat, its run-level verification
and spend caps, and whether any durable side effect is permitted before
recording a cycle.
