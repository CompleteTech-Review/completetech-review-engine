# dbt source filter identity corpus v1

`fixtures/evaluation/dbt-source-filter-identity-corpus-v1/corpus.json` pins synthetic base and head source records with independently authored finding labels. The replay calls `compareDbtSourceFreshnessFilters` directly. It covers introduced, changed and removed filters, equivalent normalized identities inherited through different paths, two `orders` sources in separate packages, and a seeded revision followed by a corrected clean revision. Full package-qualified source IDs are part of every expected finding identity.

The active-check labels match one to one: 5 true positives, 0 extras and 0 misses. Local precision is 5/(5+0) = 1.00; local recall is 5/(5+0) = 1.00. A deliberately wrong finding code produces 0 true positives, 1 extra and 1 miss (precision 0/1 and recall 0/1). The corrected revision has no finding.

Four cases are unavailable for scoring: disabled freshness, unresolved freshness thresholds, a missing effective threshold, and unknown filter state. Each pins the diagnostic source ID, side and reason; unavailable cases do not enter either active-check denominator. The replay also checks that results omit normalized identities and SQL or filter contents and remain at `model_inferred` evidence.

These are local synthetic results for the comparison helper. They do not measure an agent, provider, production data or a quality floor. No external dataset or production code is changed.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-source-filter-identity-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
