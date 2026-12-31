# PerfLens repeated query row limit corpus v1

Run the local synthetic evaluation with:

```bash
pnpm --filter @ctr/evidence exec vitest run test/repeated-query-limit-corpus.test.ts
```

The versioned fixture at `fixtures/evaluation/repeated-query-limit-corpus-v1/corpus.json`
contains fictional, caller-normalized before and after observations. Its six stable
case IDs cover a site moved between files while losing its finite limit, a shared
site name scoped to distinct functions, restored and smaller finite limits as clean
controls, and incomplete inventories independently on either side. Expected
labels are authored in the fixture rather than copied from comparator results.

The test matches full diagnostic labels one to one and checks precision and recall
on complete cases. A deliberately changed expected site identity demonstrates one
miss and one extra. The seeded cases score two true positives with no extras or
misses (precision 1.0, recall 1.0); the two incomplete cases are reported
independently as inconclusive. Outputs retain `model_inferred` evidence. This is a
small synthetic comparator evaluation, not a production corpus, external dataset,
measured runtime result, or release threshold.
