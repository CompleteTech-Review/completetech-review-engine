# Scoping release case deltas

`compareScopingReleaseCaseDeltas` calls the existing `compareScopingReleases` gate
comparison and returns that report unchanged as `comparison`. Its `cases` list is in
the loaded corpus order. Each case reports requirement and contradiction IDs newly
missed by the candidate or recovered by it, plus candidate-minus-baseline completed
rounds. IDs are local to their case, so repeated IDs such as `r1` or `c1` remain
unambiguous alongside `caseId`.

When either release does not have a complete measurement for a case, all four ID
lists and the rounds change for that case are `null`. An empty list means the case
was measured on both sides and that category had no changes. Lists are sorted by ID.
Replay case and outcome ordering does not affect the result. The aggregate scores,
tolerance and gate result continue to come from `compareScopingReleases`.

## Inspect a local replay

Load the fictional `scoping-v1` corpus and provide the same caller-supplied replay
outcomes used by the aggregate comparison:

```ts
import { compareScopingReleaseCaseDeltas } from '../../packages/evaluation/src/scope-case-release-deltas.js';

const report = compareScopingReleaseCaseDeltas({
  baselineRelease: 'release-1.2.0',
  candidateRelease: 'release-1.3.0',
  rubricId: 'scope-rubric@2.1.0',
  corpus,
  baseline: baselineReplay,
  candidate: candidateReplay,
  tolerance: {
    version: 1,
    maxAdverseChange: {
      contradictionsCaught: 0.05,
      requirementCoverage: 0.05,
      roundsToCompletion: 0.5,
    },
  },
});
console.log(JSON.stringify({ comparison: report.comparison, cases: report.cases }, null, 2));
```

For a privacy-conscious local inspection, print or save only `comparison` and
`cases` as shown. Do not serialize the corpus, replay inputs, interview answers or
question text into logs or shared artifacts. The IDs and aggregate measurements
are enough to identify which fictional cases changed. Tolerance values remain
caller-provided local inputs; this helper does not select thresholds or change a
CI gate.
