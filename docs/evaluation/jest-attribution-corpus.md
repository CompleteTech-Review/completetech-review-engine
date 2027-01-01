# FrontendForge Jest attribution corpus v1

`fixtures/evaluation/jest-attribution-corpus-v1/corpus.json` contains fictional Jest JSON reports and trusted finding associations replayed through `normalizeFrontendJestReport` and `associateFrontendJestTests`. No customer tests are executed.

The fixture defines nine stable case IDs:

- **Scored attribution cases (4):**
  - `duplicate-title-two-files`: the same assertion title (`Button renders accessible label`) fails in two separate files (`src/checkout/button.test.tsx` and `src/settings/button.test.tsx`), with each matched to its own finding while retaining file and case identity.
  - `parameterized-failures`: parameterized assertions (`EmailInput rejects invalid input (...)`) with two failures and one passing case; only the two failing cases match their independently authored findings.
  - `unrelated-failure`: a failing assertion with no trusted association produces no attributed match.
  - `passing-repair`: a previously failing assertion now passes and produces no attributed match.
- **Non-scored evidence checks (3):**
  - `skipped-assertions`: `pending` and `todo` assertions normalize to `skipped`, produce no matches, and are refused by `associateFrontendJestTests`.
  - `empty-suite`: zero suites and zero test cases normalize cleanly with no matches.
  - `startup-error`: a failed suite with zero assertion results produces zero test cases and no matches.
- **Rejected cases (2):**
  - `stale-scope`: a report whose `scope.headSha` differs from `expectedScope.headSha` throws `NormalizationError('invalid_provenance')` and cannot enter the scored set.
  - `contradictory-totals`: a report whose `numTotalTests` disagrees with the assertion count throws `NormalizationError('invalid_json')` and cannot enter the scored set.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/jest-attribution-corpus.test.ts --maxWorkers=1
```

Expected labels are authored independently in the fixture with full identity (`findingId`, `reportId`, `testCaseIndex`, `path`, and `name`) and scored one to one. Across the four scored cases the corpus produces 4 true positives, 0 false positives, and 0 misses (precision 1.0, recall 1.0). A deliberate mutation that changes the `path` of the first match to the other file yields 3 true positives, 1 false positive, and 1 miss (precision 0.75, recall 0.75), showing that file identity distinguishes duplicate assertion titles.

This is a synthetic offline check of the existing Jest report adapter and association helper. It does not measure FrontendForge model quality, execute real test suites, establish release thresholds, or modify production code or external evaluation datasets.
