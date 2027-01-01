# VisualGuard token export collision corpus v1

The synthetic corpus at
[`fixtures/evaluation/visualguard-token-name-collision-v1/corpus.json`](../../fixtures/evaluation/visualguard-token-name-collision-v1/corpus.json)
replays `compareDesignTokenNameCollisions` through the real helper in
[`token-export-collision-corpus.test.ts`](../../packages/evidence/test/token-export-collision-corpus.test.ts).
It covers a renamed CSS export that makes three keys share one custom property,
with declaration locations (including repeated declarations); an existing collision;
case-sensitive names; isolated themes and scopes; a repaired export; and an incomplete
inventory. Case IDs and label meanings are versioned; incompatible corpus changes need
a new version.

Run it with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/token-export-collision-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The scorer matches full observations one to one, including both sorted location lists.
An unmatched observation is an extra (false positive); an unmatched label is a miss
(false negative). On conclusive cases, the replay records **3 true positives, 0 extras,
0 misses**, precision **1.00** (`3/3`) and recall **1.00** (`3/3`). A deliberately
incorrect expected observation produces one extra and one miss, exercising both error
counts. The incomplete inventory is reported as unavailable and excluded from both
metrics; the helper returns no diagnostics and does not establish cleanliness for it.

This measures only exact labels against caller-normalized, fictional inputs and the
deterministic comparison helper. It does not parse CSS, verify export transformations,
authenticate source locations, assess rendered UI, estimate model quality, or establish
a VisualGuard floor or regression gate. Inventory completeness and source attribution
remain claims supplied by the producer. Official evaluation gates and companion
repositories are outside this replay.
