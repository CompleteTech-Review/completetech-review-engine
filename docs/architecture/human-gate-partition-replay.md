# Human gate partition replay

`packages/core/test/human-gate-partition-replay.test.ts` checks that dividing an
ordered observation stream into batches and round-tripping checkpoints through
JSON serialization produces the same outcome as uninterrupted replay via
`replayHumanWorkflowGateWithCheckpoint`.

## Graph and fixtures

The test uses a pinned workflow (`human-partition-review`, version `1`) with
three nodes:

- `start` (`trigger`, already recorded as `succeeded` in the ledger)
- `approve` (`human`, `requiredRole: 'repo_admin'`, `timeoutMs: 100`)
- `finish` (`finish`, depends on `approve`)

Gates start at `startedAt = 1000`, so the original deadline is `1100`. All role
checks are synthetic objects supplied inline (`repo_admin` allowed/denied,
`contributor_reviewer` allowed) and mismatches cover `runId` (`run-2`) and `nodeId`
(`other-gate`).

## Exhaustive partition cases

For a stream of length `n`, the test enumerates every non-empty contiguous split
(`2^(n-1)` partitions). Between batches, the checkpoint is serialized with
`JSON.stringify` and restored with `JSON.parse`. Each result is compared for
exact equality with uninterrupted replay across `state`, `ledger`, `workflow`,
`lastObservedAt` and `graph`.

| Scenario                                                             | Length | Splits | Expected status | `lastObservedAt` | Completion record    | `finish` graph state |
| -------------------------------------------------------------------- | ------ | ------ | --------------- | ---------------- | -------------------- | -------------------- |
| Authorized immediately before deadline after ignored signals         | 5      | 16     | `completed`     | `1099`           | `approve: succeeded` | `ready`              |
| Timeout tie at exact deadline with authorized signal                 | 5      | 16     | `incomplete`    | `1100`           | `approve: failed`    | `prevented`          |
| Equal-timestamp burst before deadline ending in authorized           | 5      | 16     | `completed`     | `1099`           | `approve: succeeded` | `ready`              |
| Terminal redelivery after completion including timeout-boundary dup  | 5      | 16     | `completed`     | `1120`           | `approve: succeeded` | `ready`              |
| Terminal redelivery after timeout including late authorized signals  | 5      | 16     | `incomplete`    | `1125`           | `approve: failed`    | `prevented`          |
| Pending stream with only irrelevant actors and mismatched identities | 4      | 8      | `pending`       | `1099`           | none                 | `waiting`            |

Across every split, the test also asserts that:

- `state.startedAt` stays `1000` and `state.deadline` stays `1100`.
- `ledger.records` contains at most one record for `approve` (zero when
  `pending`, exactly one when `completed` or `incomplete`).
- Downstream `finish` classification matches the outcome (`ready` on success,
  `prevented` on timeout, `waiting` while pending).

## Additional boundary checks

- **Empty batches:** Empty observation arrays inserted after start, between
  observations, consecutively, and after terminal completion/timeout preserve
  the original `startedAt`, `deadline`, `lastObservedAt`, completion record and
  graph classification.
- **Backdated observation after restore:** Restoring a JSON-round-tripped
  pending checkpoint (at `lastObservedAt = 1060`) and submitting an authorized
  signal at `1059` throws `Observation time precedes previous observation`
  without mutating the restored checkpoint. The same check is repeated for a
  restored terminal `incomplete` checkpoint at `lastObservedAt = 1100` with a
  signal at `1099`.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/core build && pnpm --filter @ctr/core exec vitest run test/human-gate-partition-replay.test.ts --maxWorkers=1
```

## Scope

These tests cover only the finite synthetic cases above against the internal
`replayHumanWorkflowGateWithCheckpoint` helper in `@ctr/core`. Authoritative
role verification, role revocation, durable checkpoint storage, real signal
intake and Temporal runtime wiring remain out of scope.
