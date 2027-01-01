# SpecTrace outline action retention corpus v1

The [five synthetic edits](../../fixtures/evaluation/outline-action-retention-corpus-v1/corpus.json)
replay `compareGherkinOutlineStepCoverage` on normalized Scenario Outlines. In
each edit, two outlines share a title and trade steps. The combined counts of
each source keyword and its resolved meaning stay constant. Across ten outline
comparisons, two lose their last action, six retain an action and two are
inconclusive.

| Edit                     | What the replay checks                                                                                                                                                                                             |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `shared-issue-line-swap` | The outlines swap lines 10 and 24. Only a `Then` remains on `billing:card`. The bank outline has two actions for the same issue, so `requirementHasOtherAction` is true.                                           |
| `cross-repository-loss`  | Both counter actions move online. The remaining `Given` and `Then` leave `refund:counter` without an action. Issue 17 in the other repository provides no coverage for `grove/counter#17`.                         |
| `resolved-and-survives`  | The refund outlines start from the same revision and finish with the same step counts as in the preceding edit. This time the counter keeps an `And` resolved as `when`, so neither outline loses its last action. |
| `unknown-dialect`        | The head dialect is unknown for the locker outline. The desk outline remains scorable.                                                                                                                             |
| `ambiguous-target`       | Two authorized sources claim the same locker Project requirement in the head. The desk requirement still has a unique target.                                                                                      |

## Local replay

Run the focused test from the repository root with Node 24 and dependencies installed.

```sh
pnpm --filter @ctr/evidence exec vitest run test/outline-action-retention-corpus.test.ts --maxWorkers=1 --reporter=verbose
```

The test matches each observation to one unused literal label in its case and
outcome group. Labels were written independently of the checker. Each determinate
match requires the stable scenario ID, both locations, action counts, evidence
level and authorized target (kind, fully scoped identifier and source). Losses
also require the exact reason and `requirementHasOtherAction` flag.

The focused run passed all 10 tests. Precision divides matches by observations
and recall divides matches by labels. The last row combines the first two.

| Observation      | Matches | False positives | False negatives | Precision | Recall |
| ---------------- | ------: | --------------: | --------------: | --------: | -----: |
| Last action lost |       2 |               0 |               0 |      1.00 |   1.00 |
| Action retained  |       6 |               0 |               0 |      1.00 |   1.00 |
| All determinate  |       8 |               0 |               0 |      1.00 |   1.00 |

The two head diagnostics (`unknown_dialect` and `ambiguous_link`) matched their
own labels, including location, stage and any reported reference. Both stay
outside the determinate denominators.

Changing just the scenario ID, target kind, identifier or source on the counter
loss label produces one false positive and one miss. Precision and recall each
fall to 0.50 for losses and 0.875 across the eight determinate outlines.
Duplicating the observed card loss against its one label gives precision 0.50
and recall 1.00.

These local results describe [static evidence](../architecture/gherkin-outline-step-coverage.md)
at `model_inferred` with `representsTestExecution: false`. The caller supplies
authorized targets and resolves inherited keywords. The replay does not parse
features, execute scenarios or evaluate a live agent. Production code, external
evaluations, quality floors and release gates remain unchanged.
