# Velero restore hook deadline corpus

Version 1 is [`fixtures/evaluation/restore-hook-deadline-corpus-v1/corpus.json`](../../fixtures/evaluation/restore-hook-deadline-corpus-v1/corpus.json). The focused replay calls the existing `assessVeleroRestoreHookBudgets` helper with eight independently labeled synthetic workloads. It covers exact deadline equality, an overrun beginning in a later sequential group, independent workloads with the same hook name, zero-duration hooks, missing timeouts, parallel scheduling, unresolved scope, and cumulative duration overflow.

The complete cases contain one labeled possible-overrun and three clean labels. Replay produces 1 true positive, 0 false positives, and 0 false negatives. Precision is `1/(1 + 0) = 1.00` (one predicted overrun); recall is `1/(1 + 0) = 1.00` (one labeled overrun). Four uncertain cases are kept outside both metric denominators. Swapping the first exceeding hook at `alpha.yaml:30` for the later namesake at `alpha.yaml:31` yields 0 true positives, 1 false positive, and 1 false negative, demonstrating why workload and declaration location are part of attribution.

All reported outcomes are static comparisons of caller-supplied timeout bounds with caller-supplied deadlines. Each result explicitly has `observedRestoreFailure: false`; this synthetic replay does not establish that a restore failed or that any runtime behavior occurred. The corpus is local evaluation evidence and does not set a quality floor or release gate.

Run the focused replay with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/restore-hook-deadline-corpus.test.ts --maxWorkers=1
```
