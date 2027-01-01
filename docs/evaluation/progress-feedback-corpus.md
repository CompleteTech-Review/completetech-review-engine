# JourneyWise progress feedback corpus v1

`fixtures/evaluation/progress-feedback-corpus-v1/corpus.json` is a synthetic,
offline corpus for `compareJourneyTransitionFeedback`. Its seven stable cases
cover a removed last indicator while submission stays disabled, two flows with
the same step name, a spinner replaced by a visible message, a repaired head,
an independent repeat action change, unknown dynamic presentation, and a partial
inventory.

Expected labels are authored separately from comparator output and matched one
to one by case ID, flow, step, and source path and line. Three findings score as
3 true positives, 0 false positives, and 0 misses: precision 1.00 and recall
1.00. The two inconclusive cases are checked separately. Changing an expected
source line produces one extra observation and one miss. All observations and
the comparator result remain capped at `model_inferred`.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/progress-feedback-corpus.test.ts --maxWorkers=1
```

These measurements cover only the constructed fixture and offline comparator.
They do not measure model output, runtime UI visibility, extraction completeness,
production detector quality, or establish a release threshold.
