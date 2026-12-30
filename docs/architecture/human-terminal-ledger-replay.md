# Human terminal ledger replay

`packages/core/test/human-terminal-ledger-replay.test.ts` exercises restoring
terminal human gate states through the pure `replayHumanWorkflowGate` API. It
uses the pinned workflow document and completion ledger pattern from
`packages/core/test/workflow-human-replay.test.ts`.

## Graph and fixtures

The test builds a pinned workflow with two independent human nodes
(`approve-primary` and `approve-secondary`) that both depend on `start`, share
the same required role (`repo_admin`) and timeout (`100` ms), and join into one
`finish` node.

- `approve-primary` is saved as terminal `completed` with ledger status
  `succeeded`, leaving `approve-secondary` ready and `finish` neither prevented
  nor completed.
- `approve-secondary` is saved as terminal `incomplete` at its deadline with
  ledger status `failed`, leaving `approve-primary` ready and `finish`
  prevented.

## What the test proves

1. **Terminal idempotence under late observations.** Replaying each saved
   terminal state with its returned ledger and duplicate or conflicting late
   observations (authorized duplicate, revoked permission, wrong role, wrong
   run, wrong node, and timeout-boundary observation) returns the exact saved
   result. Each human node keeps a single completion ledger record, and graph
   readiness, prevented nodes, completed nodes and terminal outcome remain
   unchanged.
2. **Missing or opposite ledger record rejection.** Pairing a saved `completed`
   state with a missing record or `failed`, and pairing a saved `incomplete`
   state with a missing record or `succeeded`, throws
   `Terminal human gate does not match completion ledger` without mutating the
   caller's state or ledger inputs.
3. **No cross-node record substitution.** Even when both human nodes share the
   same required role (`repo_admin`) and even when the other node carries the
   expected terminal status, the other node's ledger record cannot satisfy a
   missing record for the restored node. Both inputs remain unmutated.

## Local verification

Run only this test file with one worker:

```bash
pnpm --filter @ctr/core build && pnpm --filter @ctr/core exec vitest run test/human-terminal-ledger-replay.test.ts --maxWorkers=1
```

## Scope

This note and test stay within the pure replay API in `@ctr/core`. They do not
change workflow runtime behavior, persistence, signal authentication or role
definitions. Durable wake-up delivery, atomic signal/timeout arbitration and
authoritative role checks remain separate runtime work.
