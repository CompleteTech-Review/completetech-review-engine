# dbt exposure label corpus v1

The three fictional inputs in `fixtures/evaluation/dbt-exposure-label-corpus-v1/corpus.json`
replay `projectDbtExposureClassification` against labeled upstream models. The seeded
case leaves the `pii` label off the analytics customer branch, reaches that model by
two paths, includes an unresolved node, and also reaches `customer` in a separate
package. Its independent finance exposure is clean. The corrected case supplies the
missing labels and keeps the two package-qualified model identities distinct. The
inconclusive case omits observed classification metadata.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-exposure-label-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The replay checks unique required case IDs, exact exposure and model identities,
missing label provenance, affected state, and one-to-one diagnostic matches. A
mutated expected diagnostic identity produces one extra and one miss. On the current
complete cases, local diagnostic counts are 1 true positive, 0 extras, and 0 misses
(precision 1, recall 1). The one incomplete-metadata case is reported separately as
inconclusive and excluded from those counts.

These are local counts for three synthetic inputs to the normalized projection. They
do not set a quality threshold or release gate, and do not establish dbt parsing,
classification correctness, runtime behavior, or customer data exposure. Attribution
remains `model_inferred`.
