# Parallel branch vs serial replay join parity

`apps/worker/test/branch-serial-join-parity.test.ts` checks that the parallel
branch dispatcher (`dispatchWorkflowBranch`) and the offline serial replay
runner (`runWorkflowSerialReplay`) produce the same outputs, consensus inputs,
readiness classifications, and finish decision on the pinned
`branch-consensus-finish` graph (`start -> fork -> {a, b, c} -> join -> finish`).

Neither the scheduler nor the consensus policy is changed. All handlers,
deferred promises, and completion stores are synthetic and in-process.

## What is compared

- **Outputs by node**: deep equality for `start`, `fork`, `a`, `b`, `c`, `join`,
  and `finish` across both parallel completion orders (`a, b, c` and `c, b, a`)
  and serial replay.
- **Consensus inputs**: the exact `votes` array passed to
  `evaluateWorkflowConsensus` (`predecessorId`, `agentId`, `findingId`, `vote`).
- **Readiness**: `replayWorkflowGraph` classifications after the fork siblings
  complete, after `join` completes, and after `finish` completes.
- **Finish decision**: `decision` (`{ outcome: 'blocking', blocking: true }`)
  and derived finish state (`{ state: 'changes_requested' }`).
- **No duplicates or premature finish**: each sibling runs once, consensus runs
  once, no ledger record is duplicated, and `join`/`finish` never become ready
  or run while any sibling is pending or unavailable.
- **Sibling isolation**: each sibling handler receives only `fork` in its
  `dependencies` map; sibling outputs and private markers do not leak to other
  siblings across deferred completions.

## Recovery cases

1. **Serial interruption after one sibling**: `runWorkflowSerialReplay` pauses
   with `paused_step_limit` after `['fork', 'a']`. The snapshot is round-tripped
   through JSON serialization into a fresh in-memory store, then resumed. Only
   `['b', 'c', 'join']` and then `['finish']` are dispatched, and the final state
   matches the parallel baseline.
2. **Unavailable sibling (`c`)**:
   - Parallel: `dispatchWorkflowBranch` reports `unavailable: ['c']` without
     calling consensus. Restoring `shared_scanner` against a detached ledger and
     output map runs only `c`, never re-runs `fork`, `a`, or `b`, and matches
     the baseline after `join` and `finish`.
   - Serial: `runWorkflowSerialReplay` pauses with `paused_unavailable` after
     `['fork', 'a', 'b']`. Reconstructing the store from detached persisted bytes
     and restoring `shared_scanner` runs only `['c', 'join']` and then
     `['finish']`, matching the baseline.

## Legitimate execution order differences

The following differences between `dispatchWorkflowBranch` and
`runWorkflowSerialReplay` are expected by design and do not indicate a parity
bug:

- **Sibling concurrency**: `dispatchWorkflowBranch` launches ready direct
  dependents of `fork` concurrently up to `maxConcurrency` (3 in this fixture),
  so siblings may start together and settle in any order (`a, b, c` or
  `c, b, a`). `runWorkflowSerialReplay` dispatches one ready node at a time in
  deterministic lexicographical order (`a`, then `b`, then `c`).
- **Ledger record insertion order**: `dispatchWorkflowBranch` appends records
  as siblings settle and then sorts `ledger.records` by `nodeId` before
  returning. `runWorkflowSerialReplay` commits records in dispatch order
  (`fork`, `a`, `b`, `c`, `join`, `finish`). Parity comparisons sort records by
  `nodeId` because completion order is not semantically significant.
- **Join and finish orchestration boundary**: `dispatchWorkflowBranch` only
  runs the `parallel_branch` node and its direct dependents (`a`, `b`, `c`); the
  caller invokes `dispatchWorkflowNode` separately for `join` and then `finish`
  using `join`'s output decision. `runWorkflowSerialReplay` continues into
  `join`, and because `finish` requires the trusted `decision` upfront in its
  call options, the parity test pauses at `finish` (`paused_unavailable`) on the
  first call so the second call receives the actual `decision` produced by
  `join`.
- **Snapshot persistence per step**: `runWorkflowSerialReplay` reads once from
  `WorkflowSerialReplayStore` and checkpoints each terminal node via
  `commitWorkflowNodeCompletion` before advancing. `dispatchWorkflowBranch`
  holds the snapshot in memory for the duration of the branch call and returns
  the merged ledger and outputs.
