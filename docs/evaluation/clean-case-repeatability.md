# Clean-case false-block repeatability report

`cleanCaseRepeatability` in `packages/evaluation/src/clean-case-repeatability.ts`
measures whether repeated completed evaluations falsely block the same clean
cases or distribute false blocks across different clean cases.

It reuses `disciplineReceipts` and `groupedReceiptReport` to validate synthetic
recorded-reference receipts from one trusted tenant, deduplicate exact replays,
reject conflicting run deliveries, and enforce complete case-to-discipline
assignments against the supplied corpus identity. The helper performs no I/O,
network, storage, provider or agent calls.

## Grouping and identity

- Groups are keyed by exact `corpusDigest` and versioned `agent`, `agentVersion`,
  `preset`, `presetVersion`, `model`, and `modelVersion`.
- Each group retains the exact corpus identity (`id`, `revision`, `digest`),
  its sorted `configurationDigests`, its `completedRuns` count, and its
  `incompleteRuns` list.
- Within each group, clean case results are grouped by assigned `discipline` and
  `caseId`.
- Incomplete runs (`failed`, `cancelled`, `timed_out`, `incomplete`) are preserved
  separately both at the top level and per group, and never contribute clean
  observations or false blocks.

## Repeatability metrics and reconciliation

For each clean case within a discipline and configuration group, the report
records:

- `distinctRuns`: distinct completed runs containing that clean case.
- `cleanObservations`: number of clean observations counted for that case.
- `falseBlocks`: number of those observations that falsely blocked.
- `falseBlockRate`: `falseBlocks / cleanObservations`, or `null` when the
  denominator is zero.

At the discipline level, the report summarizes `affectedCleanCases` (cases with
at least one false block) and `repeatedlyBlockedCleanCases` (cases with more
than one false block). When a discipline has no clean cases, its
`falseBlockRate` remains `null`.

Contradictory `clean` labels for the same `caseId` across completed runs in the
same corpus are rejected. Summed per-case `cleanObservations` and `falseBlocks`
are reconciled against `disciplineReceipts` discipline totals and against the
`groupedReceiptReport` aggregate metrics for every group with completed runs.

This helper does not modify scoring, storage, quality thresholds or public
exports, and does not establish live provider or M1 specialist execution.
