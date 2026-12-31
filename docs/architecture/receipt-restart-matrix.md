# Planner receipt restart matrix

`test/receipt-restart-matrix.test.ts` drives a five entry approved plan through the existing paced writer. It mixes a create, update and no-op with sub-issue and blocked-by links ordered after their issue objects. The test interrupts after each durable evidence event, then creates a new caller from the saved evidence prefix while retaining simulated remote state separately. A hand-written prefix table checks `projectPlannerPartialStatus` classifications at each partial boundary.

The matrix checks that accepted writes are not dispatched a second time after restart, no-op entries are only read back, and resumed writes use the injected fake clock. A mismatched reconciliation remains pending and prevents later writes. A separate case interrupts while a pending write is being reconciled, after its readback evidence has been persisted, and resumes from that evidence.

This test establishes offline restart behavior for the receipt projection and paced writer with simulated persistence and remote state. It does not establish GitHub behavior, evidence authentication, or durability of a particular storage adapter.

Run locally:

```bash
pnpm --filter @ctr/planner exec vitest run test/receipt-restart-matrix.test.ts --maxWorkers=1
```
