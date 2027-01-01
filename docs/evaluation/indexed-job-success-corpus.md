# Indexed Job success policy corpus v1

`fixtures/evaluation/indexed-job-success-corpus-v1/corpus.json` is a versioned
offline corpus of seven rendered Indexed Job cases. It covers overlapping index
ranges whose union cannot meet `succeededCount`, an endpoint outside
`completions`, a failed rule beside a feasible alternative, a sparse valid
selection, a count equal to `completions`, a malformed rule, and an unavailable
failed render. Expected rule labels are authored in the fixture and identify the
template path, document index, rule index, and defect code.

The focused test replays each case through
`inspectHelmJobSuccessPolicyFit` from `@ctr/evidence`. It checks the exact case
inventory, one-to-one rule issue matches, each rule assessment, and Job-level
feasibility. The Job with one failed and one feasible rule remains feasible; its
failed rule is still counted as a defect. A deliberately wrong defect code
produces one false positive and one miss, and duplicate labels cannot match more
than once.

Across the five assessable cases, the fixture contains 3 rule-defect labels and
the replay returns 3 matching observations: 3 true positives, 0 false positives,
and 0 misses. Local precision is 3/(3+0) = 1.00 and local recall is 3/(3+0) =
1.00. The two valid clean cases produce no defects. The malformed-rule case and
failed-render case are reported separately as 2 inconclusive cases and excluded
from the precision and recall denominator. These small synthetic counts measure
only this local structural check; they do not establish agent quality, a quality
floor, or a CI gate.

Run from the repository root with Node 24 and dependencies installed:

```sh
pnpm --filter @ctr/evidence exec vitest run test/indexed-job-success-corpus.test.ts --maxWorkers=1 --reporter=verbose
```
