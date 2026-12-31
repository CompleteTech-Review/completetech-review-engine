# How each run affects blocking metrics

Call `presetRunMetricReconciliation(inputs)` from
`packages/evaluation/src/preset-run-metric-reconciliation.ts` with the same
receipt and configuration pairs as [groupedReceiptReport](grouped-receipt-report.md).
The caller supplies trusted receipts and independently trusted recorded configurations
for one tenant. This offline helper performs no storage or provider calls.

Each group keeps the original `metrics`, completed totals, configuration digests,
and `incompleteRuns` with their run IDs and statuses. Groups share a corpus digest
and the exact names and versions of the agent, preset and model. Timeout variants
can share a group. Each entry in `runs` identifies its own `configurationDigest`.

## Reading a run

The report lists distinct completed runs in ascending `runId` order. Exact replays
count once. Conflicting receipts fail validation. Incomplete runs contribute no
counts, even if they retain some case results. A group with only incomplete runs
has `metrics: null` and an empty `runs` array.

Each row gives the run's `completedCases`, `blockingTruePositives`,
`blockingFalsePositives`, `cleanCases` and `falseBlocks`. The `withoutRun` object
shows the four blocking and clean-case counts remaining after subtracting that
run from the group. It computes both rates from those remaining counts.

| Field               | Numerator                   | Denominator                                           |
| ------------------- | --------------------------- | ----------------------------------------------------- |
| `blockingPrecision` | Blocking true positives     | Blocking true positives plus blocking false positives |
| `falseBlockRate`    | Falsely blocked clean cases | Clean cases                                           |

A zero denominator gives `null` for that rate. For example, suppose one run
correctly flagged three blockers on a defective case and incorrectly flagged
two on a single clean case. Other runs saw two clean cases with no blockers.
The group reports blocking precision of 3/5 and a false-block rate of 1/3.
Omitting that run leaves no blockers and two clean cases, so
`withoutRun.blockingPrecision` is `null` and
`withoutRun.falseBlockRate` is 0. Omitting a group's only completed run leaves
both rates `null`.

The helper calls `groupedReceiptReport` once to validate receipts and group them.
It indexes each group by corpus and configuration digest and uses the validated
run metrics for subtraction. Apart from grouping and sorting, work is linear in
the number of inputs. The comparison describes the supplied evidence only.
Scoring, quality thresholds and package exports are unchanged.

## Offline check

The test independently regroups the receipts after removing every copy of each
omitted run and compares the remaining counts and rates.

```bash
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/preset-run-metric-reconciliation.test.ts
```
