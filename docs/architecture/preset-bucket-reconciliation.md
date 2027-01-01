# Preset bucket reconciliation

`packages/evaluation/test/preset-bucket-reconciliation.test.ts` is an offline
Vitest matrix proving that the four precision and recall buckets produced by
`presetPrRateDenominatorsReport` (`both`, `predictedOnly`, `expectedOnly`,
`neither`) reconcile exactly with the underlying receipt case evidence.

This change adds tests and documentation only. No production code, metric
definition, or storage behavior was modified because no partition defect was
found, and no changeset is added.

## Partition rules verified

Within each versioned `(corpusDigest, agent, agentVersion, preset, presetVersion,
model, modelVersion)` group, mapped completed cases are aggregated per
`(runId, normalized repository, pullRequestNumber)` before bucket assignment:

| Precision denominator (`tp + fp`) | Recall denominator (`tp + fn`) | Bucket          | Precision | Recall   | Clean PR status (`cleanPrBlockingRatesReport`) |
| --------------------------------- | ------------------------------ | --------------- | --------- | -------- | ---------------------------------------------- |
| `> 0`                             | `> 0`                          | `both`          | measured  | measured | excluded (`excludedPullRequests`)              |
| `> 0`                             | `= 0`                          | `predictedOnly` | measured  | `null`   | clean (`cleanPullRequests`)                    |
| `= 0`                             | `> 0`                          | `expectedOnly`  | `null`    | measured | excluded (`excludedPullRequests`)              |
| `= 0`                             | `= 0`                          | `neither`       | `null`    | `null`   | clean (`cleanPullRequests`)                    |

When a single PR receives a mixture of clean (`0,0,0`), missed (`0,0,fn>0`), and
spurious (`0,fp>0,0`) cases, the aggregated counts have both denominators `> 0`.
It is assigned to `both` with measured zero ratios (`precision: 0`, `recall: 0`)
rather than `null`, and it is excluded from `cleanPullRequests` in
`cleanPrBlockingRatesReport`.

## Invariants checked

1. **Independent bucket derivation**: Expected bucket membership, denominators,
   ratios, and unmapped counts are computed directly from raw completed receipt
   cases without calling `presetPrFindingRatesReport` or
   `presetPrRateDenominatorsReport`.
2. **Exact denominator conservation**: Across every group, the sum of the four
   buckets plus `unmapped` equals `groupedReceiptReport` for `completedCases`,
   `truePositives`, `falsePositives`, `falseNegatives`, precision denominator,
   recall denominator, and pooled `precision`/`recall` ratios.
3. **Clean PR cross-check**: For identical mappings,
   `cleanPullRequests === predictedOnly.pullRequests + neither.pullRequests` and
   `excludedPullRequests === both.pullRequests + expectedOnly.pullRequests`.
4. **Isolation and replay**: Exact replays (`replayed: true`) are counted once,
   failed/incomplete runs remain under `incompleteRuns` with empty buckets and
   `null` metrics, and unequal preset versions sharing a corpus digest stay in
   separate groups.
5. **Permutation invariance**: Reversing and rotating `evaluations` and
   `mappings` yields identical outputs from `presetPrRateDenominatorsReport`,
   `groupedReceiptReport`, and `cleanPrBlockingRatesReport`.

## Limits

All inputs are offline, synthetic, single-tenant `recorded-reference-v1`
receipts. This test does not establish live provider runs, durable database
storage, or owner-approved §18A baseline metrics from `#408` or `#410`.
