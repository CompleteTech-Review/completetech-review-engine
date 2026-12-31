# Scoping release comparison

`compareScopingReleases` compares two explicit `ScopingReplay` outcomes by calling
`scoreScopingReplay` against the same loaded `ScopingCorpus`. The caller supplies the
baseline and candidate release identifiers, a rubric identifier, and a version 1 tolerance
with a maximum adverse change for each metric. Tolerance values are absolute changes in
the metric's units: rates use fractions from 0 to 1 and rounds use mean rounds per case.

The returned version 1 object includes both aggregate scores, numerators and denominators,
and signed candidate-minus-baseline changes. A positive change is adverse for rounds; a
negative change is adverse for coverage and contradiction detection. A metric is a
`regression` only when its adverse change is greater than its supplied tolerance, so an
exact boundary is within tolerance. An incomplete or undefined score has a null score and
null change and is marked `incomparable`. The overall result is `regression` if any metric
regresses, otherwise `incomparable` if any metric is incomparable, otherwise
`within-tolerance`.

The gate derives adverse differences from integer counts before dividing: missed
contradictions and requirements use their count deltas over the shared expected counts,
and rounds use the candidate-minus-baseline total over the number of cases. It compares
that numeric ratio directly with the supplied tolerance, so equality passes and the
immediately smaller representable tolerance fails. Aggregate round totals must remain
safe integers; unsafe additions reject the replay. Display scores and signed changes
remain the ordinary JavaScript numbers computed by the scorer.

## Local example

Use the committed fictional `scoping-v1` corpus and caller-provided replay labels. The
following shows the comparison call; `baselineReplay` and `candidateReplay` must each
contain explicit outcomes for the corpus cases:

```ts
import { resolve } from 'node:path';
import { loadScopingCorpus } from '../../packages/evaluation/src/scoping-corpus.js';
import { compareScopingReleases } from '../../packages/evaluation/src/scope-release-comparison.js';

const corpus = await loadScopingCorpus(resolve('fixtures/evaluation/scoping-v1/corpus.json'));
const report = compareScopingReleases({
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
console.log(JSON.stringify(report, null, 2));
```

The tolerance numbers above are illustrative local inputs, not approved production policy.
The report is plain JSON and can be retained or consumed by a later CI check. This
comparison does not activate a merge gate. Corpus labels are fictional, and supplied
assessor outcomes do not establish recorded participant evidence or label truth.
