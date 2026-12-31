# Preset quality by measurement coverage

`presetQualityByMeasurementCoverage` in
`packages/evaluation/src/preset-quality-by-measurement-coverage.ts` is an internal
offline diagnostic that shows whether pull requests missing cost or verified
first-review observations are disproportionately responsible for misses (false
negatives) or false positives.

It combines `presetPrFindingRatesReport` and `presetPrMeasurementOverlap` over one
validated, plain-data input snapshot.

## Snapshot and validation

Before calling either underlying report, `snapshotInput` validates that:

- `input` is a plain, non-array, non-proxy object with exact enumerable data
  properties for `evaluations`, `mappings`, `observations`, `admissions`,
  `publications`, `asOfMs`, and `deadlineMs` (rejecting accessors, symbol keys,
  non-enumerable keys, and extra keys);
- `asOfMs` and `deadlineMs` are non-negative safe integers;
- each input array is dense, non-proxy, has at most 10,000 entries, and contains no
  extra named, symbol, non-enumerable, or accessor properties;
- each array entry passes `evaluationDocumentDigest` before being cloned with
  `JSON.parse(JSON.stringify(...))`.

Both `presetPrFindingRatesReport` and `presetPrMeasurementOverlap` then run against
that single detached snapshot, so caller mutation cannot introduce drift between
finding rates and measurement coverage.

## Joining and reconciliation rules

Within each `(corpusDigest, agent, agentVersion, preset, presetVersion, model,
modelVersion)` group:

1. Each entry in `overlapGroup.pullRequestMeasurements` is indexed by normalized
   `(repository.trim().toLowerCase(), pullRequestNumber)` and assigned to exactly one
   coverage bucket: `both`, `costOnly`, `latencyOnly`, or `neither`.
2. If two measurement rows collapse to the same normalized PR identity (for example,
   `'ORG/Repo'` and `'org/repo'` for the same PR number), the helper throws
   `Conflicting pull-request measurement mapping` instead of multiplying or dropping
   rows.
3. Each `(runId, repository, pullRequestNumber)` row from
   `findingRatesGroup.pullRequests` is looked up in that unique PR index (throwing
   `Inconsistent pull-request measurement coverage` if missing). Repeated runs for
   the same PR sum their finding counts into that PR's bucket while `pullRequests`
   counts distinct PRs in the bucket.
4. `precision` and `recall` are computed from the summed counts in each bucket:
   - `precision = truePositives / (truePositives + falsePositives)` (or `null` when `0`)
   - `recall = truePositives / (truePositives + falseNegatives)` (or `null` when `0`)
5. Unmapped cases are reported separately in `unmapped` with pooled `precision` and
   `recall`.

For every group:

- `byCoverage[bucket].pullRequests` equals `overlapGroup.pullRequests[bucket]`.
- The sum of `completedCases`, `truePositives`, `falsePositives`, and `falseNegatives`
  across the four buckets plus `unmapped` equals the original group totals from
  `presetPrFindingRatesReport`.

## Worked example

Consider one completed run for `standard@1` on one corpus with five cases:

| Case            | PR            | Cost measured | Latency measured | TP  | FP  | FN  |
| --------------- | ------------- | ------------- | ---------------- | --- | --- | --- |
| `both-case`     | `org/repo#10` | yes           | yes              | 4   | 1   | 0   |
| `cost-case`     | `org/repo#11` | yes           | no               | 1   | 0   | 3   |
| `latency-case`  | `org/repo#12` | no            | yes              | 2   | 2   | 1   |
| `neither-case`  | `org/repo#13` | no            | no               | 0   | 1   | 4   |
| `unmapped-miss` | _(unmapped)_  | n/a           | n/a              | 0   | 0   | 2   |

The report partitions the counts as follows:

| Group         | PRs | Cases | TP  | FP  | FN  | Precision | Recall |
| ------------- | --- | ----- | --- | --- | --- | --------- | ------ |
| `both`        | 1   | 1     | 4   | 1   | 0   | `0.8`     | `1.0`  |
| `costOnly`    | 1   | 1     | 1   | 0   | 3   | `1.0`     | `0.25` |
| `latencyOnly` | 1   | 1     | 2   | 2   | 1   | `0.5`     | `2/3`  |
| `neither`     | 1   | 1     | 0   | 1   | 4   | `0.0`     | `0.0`  |
| `unmapped`    | n/a | 1     | 0   | 0   | 2   | `null`    | `0.0`  |

Total reconciliation: `1+1+1+1+1 = 5` completed cases, `4+1+2+0+0 = 7` TP,
`1+0+2+1+0 = 4` FP, and `0+3+1+4+2 = 10` FN. In this example, 9 of the 10 false
negatives come from PRs missing at least one measurement or lacking a PR mapping.

## Scope

This helper remains internal (not exported from `packages/evaluation/src/index.ts`)
and does not change gate thresholds, scoring formulas, or existing report shapes.
It does not verify live GitHub publication, external observation authenticity,
durable storage, or tenant isolation.
