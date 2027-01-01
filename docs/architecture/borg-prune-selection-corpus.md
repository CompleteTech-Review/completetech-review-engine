# Borg prune selection replay corpus

`borg-prune-selection-corpus-v1` is a local synthetic replay for
`reviewBorgPruneCoverage`. The fixture stores caller-resolved base and head archive
inventories, rule inventories, memberships, expected stable series identities, and
source coordinates. The replay does not invoke Borg or infer whether an archive was
deleted.

The moved series case keeps `moved-db` as the identity while it changes from
`repo-old` to `repo-new`. Its original rule remains in `repo-old`, and an explicit
head exclusion in `repo-new` does not count as coverage. The same archive name on
`old-repo-lookalike` remains a separate series. `still-covered` loses one rule but
remains selected by another. The fixture also verifies that source attribution
survives the move and that an unknown membership plus incomplete head selection stays
uncertain instead of becoming a confirmed loss.

Labels are exact `seriesId` values from `finalRuleLosses`. The test matches each
predicted label to one unmatched expected label, then reports precision and recall;
an intentionally wrong series identity is checked as a negative control. The local
replay currently produces one true positive, zero false positives, and zero misses
(precision 1.0, recall 1.0). The negative control produces zero true positives, one
false positive, and one miss (precision 0.0, recall 0.0).

Run the replay from the repository root:

```bash
pnpm --filter @ctr/evidence exec vitest run test/borg-prune-selection-corpus.test.ts --maxWorkers=1
```

These results cover only the versioned synthetic cases in this repository. External
corpora, thresholds, and release gates are unchanged.
