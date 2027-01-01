# Retry classification corpus v1

This synthetic, independently labeled corpus exercises `validateRetryPolicies` on
normalized operation and error classification records. It covers conflicting
classifications for one error, retry of a terminal error, absent source information,
an unbounded attempt policy, repeated error names in independent repository
revisions, and policy locations that move to another line. Defective cases have
repaired counterparts, and valid clean cases are kept distinct from unknown cases.
Every expected diagnostic records its code and complete ordered source locations.
Version 1 labels are literals in
`packages/evidence/test/fixtures/evaluation/retry-classification-corpus-v1/corpus.json`.

Run from the repository root with Node 24 and pnpm:

```sh
pnpm --filter @ctr/evidence exec vitest run test/retry-classification-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

The replay requires every case ID and compares the full diagnostic multiset, so a
missing or extra diagnostic, changed code, changed source path, or moved source line
fails. It scores confirmed violation diagnostics one to one by code and all source
coordinates. The four expected and four observed violations yield 4 true positives,
0 false positives, and 0 misses: precision 4/4 = 1 and recall 4/4 = 1. Unknown
diagnostics are counted separately: 6 expected and 6 observed. Three cases are
clean, and all three remain clean. Moving one confirmed label makes the scorer
report one false positive and one miss, with precision 3/4 and recall 3/4.

This replay measures only the local helper over this small synthetic inventory. It
does not measure extraction, source snapshot binding, agent behavior, live GitHub
reviews, or the full review engine. It adds no taxonomy or schedule and makes no
change to agent floors or CI gates.
