# Offline scoping metrics

`scoreScopingReplay` in `packages/evaluation/src/scoping-score.ts` compares assessor-supplied outcomes against a trusted corpus loaded with `loadScopingCorpus`. It is separate from code-review scoring. The scorer does not execute an interview, judge text similarity, or verify that an assessor's labels are truthful. A requirement outcome names its case, requirement and exactly the expected supporting answer IDs, and explicitly says whether it was covered. A contradiction outcome names its case, contradiction and exactly the conflicting answer IDs, and explicitly says whether it was caught. Resolution correctness is not measured. Unknown or duplicate identifiers, incorrect answer references, invalid values and a different fixture version are rejected.

Each case requires an explicit outcome for every expected requirement and contradiction, a completed interview, and a positive integer round count. A round is a replay operator's recorded interview round; it is not inferred from answer count. Missing cases, missing outcomes, or missing completion information produce an incomplete case. Explicit `false` is a measured miss, not a missing result. Observed positive counts and expected counts are included even when incomplete, but all rates and rounds for that case are null. Any incomplete case makes the aggregate incomplete and its rates and mean rounds null. For a complete case, coverage is covered decided requirements divided by expected decided requirements; contradictions caught is caught contradictions divided by expected contradictions. An empty denominator yields null. Complete aggregates use summed counts for weighted rates and the arithmetic mean of case completion rounds. Input order does not affect case matching.

## Example comparison, report version 1

These fixed local labels illustrate calculation only, not a provider run or a release result. Both use the committed `scoping-v1` corpus. Each case has requirements `r1` (answer `a3`) and `r2` (`a4`), and contradiction `c1` (answers `a1`, `a2`). In the baseline all six requirements are covered, all three contradictions are caught, and all cases take four rounds. In the candidate, `browser-portal` reports `r1` uncovered and `c1` missed; all other labels and rounds are the same. All records explicitly report completion. The output's aggregate fields are:

```json
{
  "version": 1,
  "fixtureVersion": "scoping-v1",
  "baseline": {
    "status": "complete",
    "requirementsCovered": 6,
    "requirementsExpected": 6,
    "contradictionsCount": 3,
    "contradictionsExpected": 3,
    "requirementCoverage": 1,
    "contradictionsCaught": 1,
    "meanRoundsToCompletion": 4
  },
  "candidate": {
    "status": "complete",
    "requirementsCovered": 5,
    "requirementsExpected": 6,
    "contradictionsCount": 2,
    "contradictionsExpected": 3,
    "requirementCoverage": 0.8333333333333334,
    "contradictionsCaught": 0.6666666666666666,
    "meanRoundsToCompletion": 4
  }
}
```

The example combines two individual scorer reports for display; the scorer does not make a pass/fail comparison. Corpus versions identify fixture contracts, not authenticated content; operators must use the same actual fixture and retain their own outcome provenance. Release reporting, regression gating, tolerance policy and provider execution remain for their owners to decide and implement.
