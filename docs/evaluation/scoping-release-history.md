# Offline scoping release history

`buildScopingReleaseHistory` reports an explicitly ordered list of one to 100
release replay outcomes against the same loaded fictional corpus and rubric. It
rejects blank or duplicate release identities and preserves the caller's sequence;
release labels are never sorted. Each release lists the three scorer measurements
once, including the numerator and denominator. A zero denominator retains a null
score.

The caller supplies one version 1 tolerance for all adjacent comparisons. The
history calls `compareScopingReleases` for each neighboring pair and returns each
metric's signed change and comparator result. Missing cases and other incomplete
outcomes remain incomparable. The history does not skip an incomplete release to
compare nonadjacent releases, so a gap cannot be silently bridged. A one-release
history has no comparisons.

## Local usage

Load the committed fictional corpus and provide the replay results in the desired
reporting order:

```ts
import { resolve } from 'node:path';
import { loadScopingCorpus } from '../../packages/evaluation/src/scoping-corpus.js';
import { buildScopingReleaseHistory } from '../../packages/evaluation/src/scoping-release-history.js';

const corpus = await loadScopingCorpus(resolve('fixtures/evaluation/scoping-v1/corpus.json'));
const report = buildScopingReleaseHistory({
  rubricId: 'scope-rubric@2.1.0',
  corpus,
  tolerance: {
    version: 1,
    maxAdverseChange: {
      contradictionsCaught: 0.05,
      requirementCoverage: 0.05,
      roundsToCompletion: 0.5,
    },
  },
  releases: [
    { release: 'release-1.2.0', replay: baselineReplay },
    { release: 'release-1.3.0', replay: candidateReplay },
  ],
});
console.log(JSON.stringify(report, null, 2));
```

Tolerance values are local caller inputs, not approved production policy. This is
an offline report and does not change the CLI, activate a CI gate, or establish
recorded participant evidence or assessor-label truth.
