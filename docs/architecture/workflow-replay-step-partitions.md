# Workflow serial replay step partitions

`apps/worker/test/workflow-replay-step-partitions.test.ts` checks that changing
how often `runWorkflowSerialReplay` pauses cannot change the final completion
decision. Every test drives the existing offline runner against an in-memory
checkpoint port using detached deep copies (`node:v8` serialize/deserialize) of
the committed ledger and outputs whenever a caller is reconstructed after a
pause.

Two small pinned branching graphs are exercised with deterministic handlers and
no Temporal client, persistent store or new node semantics:

- **Joining graph** (`start` → `route` → `branch-alpha` / `branch-beta` → `join`
  → `finish`): compares uninterrupted execution against bounded `maxSteps`
  combinations (including `0`, `[1,1,1,1,1,1]`, `[2,2,2]`, `[3,3]`, `[0,2,1,3]`
  and `[5,1]`) and against runs where `specialist_agent` and `context_transform`
  are temporarily unavailable across pause legs.
- **Failing branch graph** (`start` → `route` → `branch-a-fail` →
  `blocked-after-a` alongside `branch-b-ok` → `sibling-after-b`, both joining at
  `join-finish`): compares uninterrupted execution against bounded `maxSteps`
  combinations and a temporarily unavailable `context_transform` leg.

For every comparison, the test asserts equality of:

- normalized ledger records (sorted by `nodeId`),
- committed output values,
- blocked (`replay.prevented`) node IDs,
- finish evidence (`WorkflowStateDecision` for the joining graph; absent when
  the downstream join is blocked), and
- per-node handler call counts (every executed node runs once and already
  committed work never runs again).

Before the final leg, every paused prefix is asserted not to report `complete`,
to still have ready or waiting nodes, and not to have written a `finish` output.

This evidence covers offline serial replay with an in-memory port only. Durable
Temporal workflow replay, persistent PostgreSQL checkpointing and live handler
retries remain outside this test.
