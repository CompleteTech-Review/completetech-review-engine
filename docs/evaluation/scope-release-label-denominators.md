# Scoping release label denominators

[scope-release-label-denominators.test.ts](../../packages/evaluation/test/scope-release-label-denominators.test.ts)
proves that `scoreScopingReplay`, `compareScopingReleases`, and
`compareScopingReleaseCaseDeltas` weight every requirement and contradiction equally
across interviews of different lengths, and use the total case count as the denominator
for `roundsToCompletion`.

## Fictional corpus and replay

The test writes a small fictional `scoping-v1` corpus with no participant data and loads
it through `loadScopingCorpus`:

- `long-billing-console`: 6 requirements, 4 contradictions, 10 answers
- `short-alpha-service`: 1 requirement, 1 contradiction, 3 answers
- `short-beta-webhook`: 1 requirement, 1 contradiction, 3 answers
- `short-gamma-static`: 1 requirement, 0 contradictions, 2 answers

Total denominators are 9 requirements, 6 contradictions, and 4 cases.

| Metric                 | Baseline (pooled) | Candidate (pooled) | Pooled change | Unweighted case mean change |
| ---------------------- | ----------------- | ------------------ | ------------- | --------------------------- |
| `requirementCoverage`  | 8 / 9             | 6 / 9              | -2 / 9        | +0.125 (0.75 -> 0.875)      |
| `contradictionsCaught` | 5 / 6             | 3 / 6              | -2 / 6        | +1 / 12 (2/3 -> 0.75)       |
| `roundsToCompletion`   | 13 / 4            | 16 / 4             | +3 / 4        | +3 / 4                      |

Because `long-billing-console` loses 3 requirements (`r4`, `r5`, `r6`) and 3
contradictions (`c2`, `c3`, `c4`) while `short-alpha-service` recovers only 1 of each
(`r1`, `c1`), the unweighted mean across cases would suggest both coverage and
contradiction detection improved, whereas the pooled label rates regress.

## What the test verifies

- Independent calculation of total labels, covered requirements, caught contradictions,
  and completed rounds matches `scoreScopingReplay` aggregates.
- `short-gamma-static` has `contradictionsCaught: null` per case (zero contradictions)
  while still contributing to the 4-case `roundsToCompletion` denominator.
- `compareScopingReleases` passes at the exact pooled adverse tolerance boundaries
  (`2/6`, `2/9`, `3/4`) and reports `regression` for every metric one representable
  float below each boundary, preserving the existing tolerance contract.
- `compareScopingReleaseCaseDeltas` preserves the aggregate report and explains the
  losses and recovery in sorted corpus-ID order.
- Reversing answer order inside the parsed corpus JSON and reversing case, outcome, and
  `answerIds` order in the replays yields identical results.
- Omitting a case (`short-beta-webhook`) marks the scorer aggregate `incomplete`,
  marks all comparison metrics `incomparable`, and sets only that case's delta fields
  to `null`.
- Supplying a corpus requirement with `status: 'unresolved'` instead of `'decided'` is
  rejected by `loadScopingCorpus`.

## Scope and limits

All corpus items and replay outcomes are fictional local inputs for offline verification.
This test does not use participant recordings, run a live scoping interview, approve
production tolerance policy, or activate a CI merge gate.
