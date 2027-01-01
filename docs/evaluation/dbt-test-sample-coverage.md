# dbt test sample coverage v1

`fixtures/evaluation/dbt-test-sample-coverage-v1/corpus.json` contains local synthetic base/head fixtures with independent defect and clean labels. The replay calls `compareDbtTestSampleCoverage` directly. It matches retained tests and named inputs by normalized manifest identifiers, checks typed caller declared boundary witnesses in complete fixture data, and reports missing equal/below/above witness categories by test and case identifier only. Row order and duplicate rows do not affect presence.

The corpus has three exact seeded witness losses and one clean reordered text fixture. Replay scores 3 true positives, 0 extras and 0 misses: precision 3/(3+0) = 1.00 and recall 3/(3+0) = 1.00. Four cases remain unknown for missing columns, null values, unsupported text ordering, and partial fixture data; they are kept out of both scoring denominators. A two-input test confirms each input is matched independently. The replay also confirms output assignment changes are diagnostic and results stay at `model_inferred` evidence without exposing fixture contents.

These are local synthetic results for the bounded comparison helper. They do not measure a reviewer, provider, production data or a quality floor. No SQL is executed. Runtime integration and external evaluation remain open for the owning evidence and evaluation teams.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/dbt-test-sample-coverage.test.ts --maxWorkers=1 --reporter=verbose
```
