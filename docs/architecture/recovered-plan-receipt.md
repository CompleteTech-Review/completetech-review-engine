# Recovered paced plan receipt

`recovered-plan-receipt.test.ts` composes a complete synthetic inventory,
`planObjectDiff`, `driveProjectPartialWriteReceipt`,
`projectPartialWriteReceipt` and `renderVerifiedReceiptComment`. The inventory
already contains a stale label and an unchanged milestone, so the approved plan
has one create, one update and one no-op.

The in-memory writer applies the new issue remotely and then throws. Its first
readback is unavailable, leaving a persisted `begin_write` and a pending receipt.
The final comment renderer rejects that accumulated evidence. Recovery starts
from the saved evidence and the same in-memory inventory; it reads the issue
before dispatching another write, confirms its stable ID, updates the label, and
reads the unchanged milestone. The test verifies that the issue create ran only
once and checks final action counts, issue number, readiness and both links
against fixed expected values.

The fixture also rejects evidence under an edited draft binding and rejects a
second, conflicting readback for the recovered issue. The injected clock makes
write pacing deterministic. No GitHub writes, comments, approval changes or
transport changes are involved.

Run the focused test with:

```sh
pnpm --filter @ctr/planner exec vitest run test/recovered-plan-receipt.test.ts --maxWorkers=1
```

This demonstrates the offline orchestration and receipt contract. Durable
evidence storage, concurrent caller coordination, production authorization and
live GitHub readback remain caller responsibilities.
