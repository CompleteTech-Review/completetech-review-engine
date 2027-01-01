# Pooled preset precision and recall leave one PR out

`presetQualityLeaveOnePrOut` in
`packages/evaluation/src/preset-quality-leave-one-pr-out.ts` is an internal,
offline analysis helper. It reuses `presetPrFindingRatesReport` to retain its
receipt validation, exact replay handling, mapping rules, and grouping by exact
corpus digest plus versioned agent, preset, and model configuration. It does not
change gate decisions, weighting defaults, public exports, or existing reports.

For each group, `totals` contains pooled completed case, true positive, false
positive, and false negative counts, including unmapped observations, followed
by pooled precision and recall. Each `leaveOnePullRequestOut` row aggregates a
normalized repository and PR number across every run in that group. Its
`excluded` counts are subtracted from `totals` before `remaining` precision and
recall are calculated. `precisionShift` and `recallShift` are the remaining
ratio minus the original pooled ratio. This uses counts throughout; it never
averages case or PR percentages. The inherited `unmapped` object remains
visible as its own contribution and is not treated as a PR exclusion.

Precision is `TP / (TP + FP)` and recall is `TP / (TP + FN)`. A zero
denominator produces a null ratio. A shift is also null if either its original
or remaining ratio is undefined. Repository names are normalized as in the
source report, and same-number PRs in different repositories remain distinct.

The source report accepts at most 10,000 evaluation inputs and at most 32
results per receipt. Mappings must refer to unique completed cases and have a
nonblank repository, positive safe PR number, and matching preset. Callers
remain responsible for mapping authenticity and tenant isolation. This helper
does not authenticate mappings or establish provider execution.

Focused test:

```sh
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/preset-quality-leave-one-pr-out.test.ts
```
