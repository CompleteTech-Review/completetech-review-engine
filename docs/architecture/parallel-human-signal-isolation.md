# Parallel human signal isolation

`packages/core/test/parallel-human-signal-isolation.test.ts` exercises two
parallel human gate nodes with the same required role and different deadlines
through the pure `replayHumanWorkflowGate` API in `@ctr/core`. It follows the
pinned workflow and shared completion ledger pattern used by
`packages/core/test/workflow-human-replay.test.ts` and
`packages/core/test/human-terminal-ledger-replay.test.ts`.

## Fixture

The test defines one pinned workflow (`key: 'parallel-human-signal-isolation'`,
`version: 1`, `contentDigest: 'c'.repeat(64)`) with four nodes:

- `start`: `trigger` (`pull_request`), pre-recorded as `succeeded` in the
  initial shared ledger.
- `approve-short`: `human` depending on `start`, `requiredRole: 'repo_admin'`,
  `timeoutMs: 100` (started at `1000`, deadline `1100`).
- `approve-long`: `human` depending on `start`, `requiredRole: 'repo_admin'`,
  `timeoutMs: 250` (started at `1000`, deadline `1250`).
- `finish`: `finish` joining `['approve-short', 'approve-long']`.

Each branch keeps its own JSON-serialized `HumanGateState` snapshot
(`JSON.parse(JSON.stringify(state))`) while sharing one
`WorkflowCompletionLedger`. Every assertion verifies ledger identity
(`key`, `version`, `contentDigest`, and exact `records`) and full graph
classification (`ready`, `completed`, `waiting`, `prevented`).

## What the test proves

Both branch orders (`approve-short` then `approve-long`, and `approve-long`
then `approve-short`) are run:

1. **Cross-node and cross-run isolation at equal timestamps.** Interleaved
   equal-time authorized signals addressed to the sibling node or to
   `other-run` leave the target branch `pending`, leave the ledger unchanged,
   and keep both branches ready with `finish` waiting. Adding an authorized
   signal for the intended branch at the same timestamp advances only that
   branch to `completed` and appends only its `succeeded` record; replaying
   the pending sibling against the updated shared ledger with first-branch or
   other-run signals leaves the sibling `pending` with its original deadline.
2. **Restored sibling timeout prevents the join.** Restoring the pending
   sibling from JSON-serialized state and reaching its exact deadline yields
   `incomplete` (even when an authorized signal arrives at the deadline),
   records `failed` in the shared ledger, and moves `finish` to `prevented`
   (not `ready` or `completed`). Late signals after timeout leave state,
   ledger, and graph unchanged.
3. **Authorized control satisfies the join.** When the restored sibling is
   authorized before its deadline in either branch order, both human nodes
   record `succeeded`, `finish` becomes `ready`, and subsequent cross-node or
   cross-run replays remain idempotent.
4. **Restored state mismatch rejection.** Supplying `approve-short`'s saved
   state under `approve-long` or `other-run` throws
   `Restored human gate does not match run and pinned node` without mutating
   the caller's state or ledger inputs.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/core build && pnpm --filter @ctr/core exec vitest run test/parallel-human-signal-isolation.test.ts --maxWorkers=1
```

## Limits and scope

This suite tests the pure offline replay helper only and leaves production code
unchanged. It does not cover:

- Temporal workflow execution, durable timers, or signal delivery ordering.
- Authoritative role lookup, authentication, or revocation checks before signal
  commit (signals supply caller-provided `roleCheck` results; the ADR remains
  an owner decision).
- New gate policies, retry rules, or persistence/atomicity across concurrent
  workers writing to the shared completion ledger.
