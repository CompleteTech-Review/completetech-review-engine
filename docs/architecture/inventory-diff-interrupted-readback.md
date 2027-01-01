# Interrupted inventory diff and readback receipt

`inventory-diff-interrupted-readback.test.ts` composes the paged
`readRepositoryInventory` reader, `planObjectDiff`,
`projectPartialWriteReceipt`, `projectPlannerPartialStatus` and
`renderVerifiedReceiptComment` against an in-memory multi-page source.

The synthetic approved roster covers one create (`issue:bootstrap`), one update
(`label:ready`) and one no-op (`milestone:m4`). An unrelated label on a second
page confirms that cursor pagination runs to completion while issue types stay
separate reference data outside `InventorySnapshot.objects`.

## Two distinct observations

1. **Refreshed inventory diff**: After `issue:bootstrap` has started writing,
   re-running `readRepositoryInventory` and `planObjectDiff` with the object now
   present in the repository produces a proposal where `issue:bootstrap`
   converges to `no_op`. That refreshed plan describes the current repository
   state, not the outcome of the in-flight run. Passing the original
   `begin_write` event against the refreshed `no_op` plan is rejected with
   `invalid write start`.
2. **Original receipt readback**: The original receipt projected from
   `initialPlan` and `pausedEvidence` remains `pending_readback` even after the
   inventory refresh. It clears only when matching `read_back` evidence for the
   original binding, key, ID and digest arrives, and it retains the original
   action counts (`create: 1, update: 1, no_op: 1`) rather than adopting the
   refreshed proposal's `no_op` classification.

## Negative controls and rendering

- A foreign draft binding (`session-foreign`) and a changed draft digest
  (`draft-v3-changed`) are rejected by both `projectPartialWriteReceipt`
  (`binding mismatch`) and `renderVerifiedReceiptComment`
  (`approved binding mismatch`).
- A `read_back` observation carrying a mismatched object digest leaves the
  receipt pending instead of verifying the object.
- While incomplete, `projectPlannerPartialStatus` renders the partial status
  preview and `renderVerifiedReceiptComment` rejects the evidence with
  `incomplete readback`. Once all matching readbacks arrive,
  `renderVerifiedReceiptComment` renders the complete receipt and
  `projectPlannerPartialStatus` rejects it as already complete.

Run the focused test with:

```sh
pnpm --filter @ctr/planner exec vitest run test/inventory-diff-interrupted-readback.test.ts --maxWorkers=1
```

This exercise is strictly offline and introduces no approval rules, issue
writes, transport calls or client integrations. Durable evidence storage,
authorization, concurrency coordination and live GitHub readback remain caller
responsibilities.
