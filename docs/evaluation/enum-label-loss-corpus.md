# DataGuard enum label loss corpus v1

The fictional, versioned schema snapshots in `fixtures/evaluation/enum-label-loss-corpus-v1/corpus.json` exercise adjacent revisions with independently authored expectations. The v1 to v2 transition drops a used `billing.payment_state` label, changes `void` to uppercase `NEW` (case-sensitive loss), removes multiple labels from that type, and retains a same-named type with its labels in the `warehouse` schema. It also includes a pure reorder and addition in `billing.shipment_state`, and removes the whole `legacy.temporary_state` type. The v2 to repaired-v3 transition restores the removed labels. No migration is executed.

From the repository root with Node 24 and dependencies installed, replay the corpus with:

```sh
pnpm --filter @ctr/evidence exec vitest run test/enum-label-loss-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test checks exact schema, type, label, and sorted source references in one-to-one matching. Two supported label-loss observations produce 2 true positives, 0 false positives, and 0 misses: precision is 2/2 = 1 and recall is 2/2 = 1. The failure probe changes one observed label and adds one unrelated schema/label; the correct second observation still matches, while the altered label is a false positive and one genuine miss remains. Its precision is 1/3 and recall is 1/2. The incomplete inventory is rejected separately and counted as unavailable, outside the score. The repaired final revision has no expected loss diagnostics.

This measures only this small offline comparator corpus over fictional declarations. It does not measure production migration behavior, stored rows, DataGuard model quality, real-world prevalence, or a per-agent floor. External evaluation, CI gating, and floor selection remain open for their owners.
