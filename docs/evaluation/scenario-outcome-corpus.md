# SpecTrace scenario outcome-loss corpus v1

`scenario-outcome-corpus-v1` is a synthetic, offline corpus in
`fixtures/evaluation/scenario-outcome-corpus-v1/corpus.json` for
`compareGherkinStepOutcomes`. Its seven paired normalized revisions cover:

- `all-then-steps-removed`: keeping a requirement link intact while removing every
  `Then` step from the sole linked scenario.
- `retained-outcome-via-resolved-and`: removing the primary `Then` step while a
  caller-resolved `and` step (`resolvedKeyword: "then"`) preserves an outcome.
- `moved-scenario-stable-id`: moving a scenario to a new file, line, and title
  without changing its stable ID while removing its last `Then` step.
- `alternate-coverage-survives`: removing the last outcome from one scenario while
  a second scenario linked to the same authorized requirement retains an outcome.
- `same-issue-number-two-repos`: reusing issue number `#42` in `north/alpha#42`
  and `north/beta#42` so a loss in one repository does not borrow coverage from
  the other.
- `dynamic-expansion-inconclusive`: marking a head scenario with
  `dynamicExpansion: true` so it remains inconclusive.
- `unknown-dialect-inconclusive`: marking a head revision with
  `dialectKnown: false` so it remains inconclusive.

Expected labels are authored independently in the fixture and are not generated
from helper output.

From the repository root, with Node 24 and dependencies installed, run:

```sh
pnpm --filter @ctr/evidence exec vitest run test/scenario-outcome-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The Vitest suite requires the exact seven stable case IDs, checks that every
label's `caseId` matches its parent case, and matches results one to one. Losses
are scored by case, scenario ID, and authorized target (`kind`, `identifier`,
`source`); alternate coverage (`requirementHasOtherOutcome`) is checked
separately. Retained outcomes and inconclusive entries (`dynamic_expansion` and
`unknown_dialect`) are also matched one to one. The measured counts are:

- Losses: 4/4 (0 false positives, 0 false negatives, precision 1.00, recall 1.00)
- Alternate coverage: 4/4 (0 false positives, 0 false negatives, precision 1.00, recall 1.00)
- Retained outcomes: 3/3 (0 false positives, 0 false negatives, precision 1.00, recall 1.00)
- Inconclusive outcomes: 2/2 (`dynamic_expansion` and `unknown_dialect`)

A separate assertion changes an expected label from `north/alpha#42` to
`north/beta#42` and verifies one false positive and one miss (precision 0, recall
0), and verifies that duplicated actual records can consume a label only once.

This synthetic corpus measures only `compareGherkinStepOutcomes` on paired
normalized inputs. Output is `model_inferred` with
`representsTestExecution: false`. It does not measure live test execution,
parser extraction, authorization, real repositories, external evaluation
datasets, or release thresholds, and it leaves production code, external
datasets, and release gates unchanged.
