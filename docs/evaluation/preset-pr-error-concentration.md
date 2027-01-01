# Error concentration by pull request and preset

`presetPrErrorConcentrationReport({ evaluations, mappings })` adds four
`buckets` to each group in the [per-PR finding report](preset-pr-finding-rates.md).
It shows whether a preset's precision losses (false positives) and recall losses
(false negatives) come from the same mapped pull requests or different ones.

The report keeps the original PR rows, grouped metrics, null rates, incomplete
runs, and `unmapped` totals. Grouping, identity, replay handling, and input
validation come directly from `presetPrFindingRatesReport`. Each mapped PR row
is keyed by `(run, trimmed lower-case repository, pull request number)` after
combining its completed cases. Exact receipt replays count once.

| Bucket               | False positives (FP > 0) | False negatives (FN > 0) |
| -------------------- | ------------------------ | ------------------------ |
| `both`               | Yes                      | Yes                      |
| `falsePositivesOnly` | Yes                      | No                       |
| `falseNegativesOnly` | No                       | Yes                      |
| `neither`            | No                       | No                       |

Each bucket reports `pullRequests`, `completedCases`, `truePositives`,
`falsePositives`, and `falseNegatives`.

This differs from [`presetPrRateDenominatorsReport`](preset-pr-rate-denominators.md),
which partitions PRs by whether precision (`TP + FP > 0`) and recall
(`TP + FN > 0`) have a denominator. A PR with correct detections and no errors
(`TP = 2, FP = 0, FN = 0`) falls into `both` in the denominator report because
both rates are defined, but into `neither` here because it has no errors. A PR
with correct detections alongside misses (`TP = 2, FP = 0, FN = 1`) falls into
`both` in the denominator report, but into `falseNegativesOnly` here.

## Worked example

Suppose one run in a group has six completed cases:

| Case | PR       | TP  | FP  | FN  |
| ---- | -------- | --- | --- | --- |
| `c1` | `#10`    | 0   | 2   | 0   |
| `c2` | `#10`    | 0   | 0   | 1   |
| `c3` | `#11`    | 1   | 0   | 2   |
| `c4` | `#12`    | 2   | 1   | 0   |
| `c5` | `#13`    | 0   | 0   | 0   |
| `c6` | unmapped | 1   | 0   | 1   |

After aggregating cases per `(run, repository, PR)`:

| Bucket               | Pull requests | Completed cases | TP  | FP  | FN  |
| -------------------- | ------------- | --------------- | --- | --- | --- |
| `both`               | 1 (`#10`)     | 2               | 0   | 2   | 1   |
| `falseNegativesOnly` | 1 (`#11`)     | 1               | 1   | 0   | 2   |
| `falsePositivesOnly` | 1 (`#12`)     | 1               | 2   | 1   | 0   |
| `neither`            | 1 (`#13`)     | 1               | 0   | 0   | 0   |
| `unmapped`           | —             | 1               | 1   | 0   | 1   |

Summing the four buckets and `unmapped` reconstructs the group totals:
6 completed cases, `TP = 4`, `FP = 3`, `FN = 4`, giving precision `4/7` and
recall `4/8`. Note that PR `#10` had errors split across two cases (`c1` and
`c2`), so it is counted once in `both`.

This internal helper in `packages/evaluation/src/preset-pr-error-concentration.ts`
runs offline, sets no quality targets or thresholds, and adds no public export
to `@ctr/evaluation`.

Run the focused test from the repository root with one worker:

```sh
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/preset-pr-error-concentration.test.ts
```
