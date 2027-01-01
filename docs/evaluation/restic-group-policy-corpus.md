# Restic grouping policy corpus v1

The hand-labeled synthetic corpus at
[`fixtures/evaluation/restic-group-policy-corpus-v1/corpus.json`](../../fixtures/evaluation/restic-group-policy-corpus-v1/corpus.json)
replays `reviewResticGroupingDrift` through the focused `@ctr/evidence` Vitest
suite. Labels bind case, finding kind, repository, policy, removed and added
dimensions (or uncertainty reasons), and both normalized source locations.

Coverage includes grouping expansion, contraction, replacement, reordered
dimensions, explicit empty grouping, and an unknown grouping paired with a
corrected policy. Two repositories use the same policy identifier and have
equal-sized dimension changes; exchanging their labels preserves the aggregate
finding count but fails the identity-bound comparison.

## Focused command

From the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/restic-group-policy-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

Measured replay: 6 TP, 0 FP, 0 FN; precision `1` (6/6), recall `1` (6/6).
The five explicit changed-grouping observations score 5/5 precision and recall;
the unresolved grouping is independently scored 1/1. Reordered dimensions emit
no finding. Exchanging the two repositories yields 0 TP, 2 FP, and 2 FN despite
the unchanged aggregate count. The test also verifies one-to-one consumption, so
duplicate findings cannot reuse a label.

These are synthetic normalized configuration observations. The evaluator does
not infer restic defaults, forecast snapshot deletion, access repositories, or
establish restore success or compliance. Production code, external datasets, and
quality floors are unchanged.
