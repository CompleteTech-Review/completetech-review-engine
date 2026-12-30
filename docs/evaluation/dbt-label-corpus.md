# DataSteward dbt classification label corpus v1

This fictional, hand-labeled corpus evaluates `projectDbtClassificationCoverage`
against normalized dbt records in
`fixtures/evaluation/dbt-label-corpus-v1/corpus.json`. Expected missing-label
observations are authored in the fixture independently of projection output.
The corpus contains no SQL, production records, or warehouse access.

The six exact cases cover direct inheritance, a shared upstream source reaching
two changed models, a diamond dependency, two sources requiring the same label,
absent model metadata plus an unresolved dependency, and a corrected head whose
observed label satisfies its obligation. The missing-label identity includes the
model ID, label, and complete sorted supporting source set. Repeated paths in the
diamond therefore cannot increase the obligation count.

The test requires the exact case ID set and matches observations as multisets,
consuming each expected observation at most once. Its perturbation check shows
that a wrong label yields one false positive and one miss. A repeated correct
observation yields a false positive without consuming the expected observation
twice. Models marked uncertain by absent metadata or unresolved lineage are
reported separately from models explicitly satisfying their supplied obligations.

## Results

The current deterministic replay produces 7 true positive missing-label
observations, 0 false positives, and 0 misses: precision 7/7 and recall 7/7.
The two expected diagnostics also match: precision 2/2 and recall 2/2. Two models
are unavailable for a clean determination: one has no observed metadata and one
has an unresolved dependency. These unavailable models are not counted as
missing-label scoring observations. The corrected-head case has no missing label
and is explicitly clean for its supplied obligation.

## Local command

From the repository root with Node 24 and pnpm:

```sh
pnpm install --frozen-lockfile --prefer-offline
pnpm --filter @ctr/evidence exec vitest run test/dbt-label-corpus.test.ts --maxWorkers=1 --disableConsoleIntercept
```

## Scope and limits

This is an offline evaluation of the deterministic helper against fictional
source obligations and model labels. It does not validate real classification
policy, label correctness, SQL behavior, dbt execution, the DataSteward model or
specialist, companion data, quality floors, or CI policy. Those remain outside
this corpus.
