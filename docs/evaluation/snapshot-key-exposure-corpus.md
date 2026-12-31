# dbt snapshot key exposure corpus v1

[`fixtures/evaluation/snapshot-key-exposure-corpus-v1/corpus.json`](../../fixtures/evaluation/snapshot-key-exposure-corpus-v1/corpus.json) contains synthetic base and head revisions with hand-authored exposure identities. The focused Vitest replay calls `compareDbtSnapshotKeyClassification` directly and compares the complete observation, including snapshot ID, package-qualified source model, column, current classifications, causes, and evidence level.

The cases cover a partial composite-key addition while retaining prior components, a newly added classification on an unchanged key component, same-named columns from different package models, a shared source producing two snapshot-specific observations, a reordered clean key, and a removed component. Five labeled observations match one to one: 5 true positives, 0 extras, and 0 misses. Local precision is 5/(5+0) = 1.00; local recall is 5/(5+0) = 1.00. A deliberately corrupted source-column label yields 4 true positives, 1 extra, and 1 miss.

One separate case contains an unresolved expression with no source coordinate. Its case metadata records one unavailable lineage component; it is excluded from both scoring denominators and is not counted as a measured clean comparison. The helper itself does not report unresolved lineage, so the corpus marks that evidence limitation explicitly. The removal and reordered-key cases have complete resolved lineage and are measured as clean comparisons.

These are local synthetic results for the comparison helper. They do not assess production behavior, external evaluation runs, or a quality floor. No production code, external evaluation, or quality threshold is changed.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/snapshot-key-exposure-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
