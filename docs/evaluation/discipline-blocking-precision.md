# Offline pooled blocking precision by discipline

`disciplineBlockingPrecision` in
`packages/evaluation/src/discipline-blocking-precision.ts` reports blocking
finding precision by discipline inside each pinned agent, preset, and model
configuration group. It reuses `disciplineReceipts` validation and attribution,
then uses the scorer's existing `blockingTruePositives` and
`blockingFalsePositives` classifications for each assigned case.

For each corpus, configuration group, and discipline, the helper pools matched
blocking findings and assessed blocking findings across completed runs before
division. The denominator is matched plus unmatched blocking findings; advisory
findings do not enter it. A blocker without a matching expected finding counts
even on a clean case. When no blocking findings were assessed, precision is
`null` and both counts remain available to show why the denominator is
unavailable. It does not use clean cases as the denominator.

Corpus ID, revision, and digest are retained. Agent, preset, and model revisions
remain part of the group identity. Exact duplicate receipts count once;
conflicting receipts are rejected. Incomplete runs are listed separately and
never add measured findings. Ordering is deterministic.

The report uses validated supplied corpus labels and recorded receipts, but
does not authenticate their source or execution claims. It makes no inference
about unexecuted cases, sets no threshold, and does not establish an M1
baseline. Tests use synthetic receipts and cover uneven case totals, clean-case
unmatched blockers, advisory findings, duplicate and conflicting receipts,
missing denominators, incomplete runs, and distinct model revisions.
