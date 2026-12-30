# ModelGuard output array restriction corpus v1

The six versioned fictional cases in
`fixtures/evaluation/output-array-restriction-corpus-v1/corpus.json` replay the
numeric array item bounds and array uniqueness comparators against separate
supported projections of the same schema changes. The cases cover newly required
collection uniqueness, a tightened numeric item bound, both changes together,
relaxed constraints, a corrected input with no delta, and unsupported referenced
item schemas. Expected labels are authored in the corpus independently of
comparator output. Collection labels use the array property path and `collection`;
numeric item labels append the reserved `$item` segment and use `items`.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/output-array-restriction-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay requires the exact six unique case IDs, matches every diagnostic one to
one by path, constraint scope and change code, and checks the `model_inferred`
evidence ceiling. The supported comparisons produce two true positives, zero
extras and zero misses for each comparator (precision 1 and recall 1). The
unsupported item schema is inconclusive for each comparator and is reported
separately, outside the supported score. A mutated expected item path produces one
extra and one miss, demonstrating that identity drift is counted.

These are local counts from six fictional inputs to two bounded offline
comparators. They do not measure model calls, schema extraction, ModelGuard quality,
external evaluations, or production outcomes. Inconclusive cases do not establish
clean behavior. Quality thresholds and release gates remain unchanged.
