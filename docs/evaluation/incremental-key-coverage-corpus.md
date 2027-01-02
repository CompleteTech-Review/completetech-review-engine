# Incremental key coverage corpus v1

This versioned synthetic corpus exercises the private `compareDbtIncrementalKeyTestFit` entry point with normalized base and head dbt metadata. Its `version` and `cases` envelope follows the local example in `access-first-baseline-v1`; the labels here are hand-authored for incremental key coverage and are compared against the helper's complete result.

## Cases and scoring

| Case                                                        | Label        | Expected behavior                                                                                                                                                |
| ----------------------------------------------------------- | ------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `retained-test-id-stale-composite-columns`                  | defect       | Same test ID and enabled state, but head test retains old columns after the composite key grows.                                                                 |
| `replacement-test-reordered-columns`                        | clean        | A replacement test covers the changed key with columns in a different order.                                                                                     |
| `single-column-filtered-and-sibling-tests-do-not-cover-key` | defect       | Separate single-column tests, a filtered full combination, and an exact combination attached to a sibling model do not replace the target model's full-key test. |
| `unresolved-key-expression-kept-as-diagnostic`              | inconclusive | An unsupported head key expression is recorded as a diagnostic and is not scored as a coverage-loss finding.                                                     |

Findings are keyed by their complete JSON object and prefixed with the PR case ID before scoring, so matches cannot cross case boundaries. The corpus yields 2 true positives, 0 false positives, and 0 misses (precision 1.00, recall 1.00). Injecting a duplicate finding yields precision 2/3 and recall 1.00. Dropping one true finding yields precision 1.00 and recall 0.50. Clean and inconclusive cases contribute no expected findings; diagnostics are asserted as part of the complete result but are not findings in the score.

## Focused command

From the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run --maxWorkers=1 test/incremental-key-coverage-corpus.test.ts
```

The test asserts the complete case inventory and each complete helper result, including diagnostics. Labels are synthetic and locally authored. This measures normalized metadata behavior only; it does not parse dbt projects, verify actual warehouse uniqueness, use external corpora, or establish an owner-set quality floor. Production behavior, external evaluation corpora, and owner-set floors remain unchanged.
