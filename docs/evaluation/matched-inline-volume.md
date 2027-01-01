# Matched inline volume

`matchedInlineVolume` in `packages/evaluation/src/matched-inline-volume.ts`
compares per pull request inline comment totals between two explicitly selected
corpus and configuration groups. It applies the same shared corpus, agent and
preset pins, PR identity, run ambiguity, and exact mapped case/head coverage
rules as `presetPairedQualityShift`. Missing PR counterparts, multiple runs
claiming a PR in one side, and incomplete or changed case/head coverage remain
listed in `excludedPullRequests`.

Each eligible row reports left and right totals and the signed change
(`rightInlineComments - leftInlineComments`). Cohort counts report increased,
decreased and unchanged PRs. `cohortStatus` is `empty` when no PR was eligible;
in a measured cohort, a zero inline comment count is an observed value and is
not confused with a missing measurement. Counts aggregate all mapped cases for
one normalized repository/PR in the selected completed run. Repeated identical
receipt records and repeated mapping identities are counted once, following
`groupedReceiptReport` and `mappedInlineCommentsReport`.

The report is offline and does not change public exports or live integrations.
For complete selected groups, totals across eligible PR rows reconcile with
`inlineVolumeDistributionReport`'s per-PR distribution totals. The row table
also exposes offsetting changes that a distribution alone cannot show. Callers
remain responsible for trusted, tenant-scoped receipts and correct mappings;
these synthetic tests do not establish live GitHub mapping accuracy.
