# Scoping release round contributions

`compareScopingReleaseRoundContributions` in
`packages/evaluation/src/scope-release-round-contributions.ts` explains the
`roundsToCompletion` outcome of a scoping release comparison when faster interviews
offset slower ones.

It snapshots the caller-supplied corpus and replay inputs once, validates them through
`compareScopingReleases`, and returns that aggregate gate report unchanged as
`comparison`. All round groups are derived from the same validated comparison snapshot
using `scoreScopingReplay`, so the existing gate verdict, tolerance reference, scores,
numerators, and denominators are preserved without drift.

## Grouping and reconciliation

Every corpus case appears in exactly one group, ordered deterministically by `caseId`:

- `longer`: paired cases where both releases are `complete` and
  `candidateRounds > baselineRounds` (`roundChange > 0`).
- `shorter`: paired cases where both releases are `complete` and
  `candidateRounds < baselineRounds` (`roundChange < 0`).
- `unchanged`: paired cases where both releases are `complete` and
  `candidateRounds === baselineRounds` (`roundChange === 0`).
- `incomplete`: cases where either release is `incomplete` in `scoreScopingReplay`
  (missing case, missing requirement or contradiction outcome, `completed: false`, or
  `rounds: null`). Each entry records `baselineStatus`, `candidateStatus`,
  `baselineRounds`, and `candidateRounds` (`number | null`).

Each comparable group (`longer`, `shorter`, `unchanged`) reports `caseCount`, `caseIds`,
total `baselineRounds`, total `candidateRounds`, signed `roundChange`
(`candidateRounds - baselineRounds`), and per-case `cases`. Empty groups always carry
`caseCount: 0`, zero totals, and empty arrays. Input case and outcome ordering does not
change the result.

Sums reconcile directly against `scoreScopingReplay` and
`comparison.metrics.roundsToCompletion`:

- `longer + shorter + unchanged` equals `comparableCaseCount`,
  `comparableBaselineRounds`, `comparableCandidateRounds`, and `comparableRoundChange`.
- Adding `incomplete` reconciles `totalCaseCount` with both `roundsToCompletion`
  denominators, and reconciles `totalBaselineRounds` and `totalCandidateRounds` with
  both `roundsToCompletion` numerators and the `scoreScopingReplay` round totals
  (observed rounds from complete cases, with incomplete sides contributing `0`).

## Local inspection example

Load the fictional `scoping-v1` corpus and pass the same caller-supplied replay
outcomes used by `compareScopingReleases`:

```ts
import { resolve } from 'node:path';
import { loadScopingCorpus } from '../../packages/evaluation/src/scoping-corpus.js';
import { compareScopingReleaseRoundContributions } from '../../packages/evaluation/src/scope-release-round-contributions.js';

const corpus = await loadScopingCorpus(resolve('fixtures/evaluation/scoping-v1/corpus.json'));
const report = compareScopingReleaseRoundContributions({
  baselineRelease: 'fictional-release-1.2.0',
  candidateRelease: 'fictional-release-1.3.0',
  rubricId: 'fictional-scope-rubric@2.1.0',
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

For privacy-conscious local inspection, print or save only `report` (`version`,
`comparison`, and `rounds`). Do not serialize the corpus, replay inputs, interview
answers, or question text into logs or shared artifacts.

## Offline boundary

This helper runs entirely offline over the local fictional `scoping-v1` corpus and
caller-supplied assessor outcomes. It does not run live interviews, invoke model
providers, read from GitHub, or verify whether assessor labels are truthful. The
tolerance values in the example are illustrative local inputs, not approved release
policy. Threshold selection, recorded-corpus approval, per-release reporting on an
approved corpus, and CI regression gating remain open for the responsible owners and
blocked upstream dependencies.
