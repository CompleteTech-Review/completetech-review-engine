# Offline pooled precision and recall across matched preset PRs

`matchedPresetRateTotals` in
`packages/evaluation/src/matched-preset-rate-totals.ts` compares two explicitly
pinned groups using the same PR, case, and head selection as
`presetPairedQualityShift`. The report retains both corpus and configuration
pins, the number of paired PRs and cases, side-specific totals, exclusions, and
unmapped observations.

For each side, true positives, false positives, and false negatives are summed
across cases in the paired PR set before rates are computed. Precision is
`TP / (TP + FP)`; recall is `TP / (TP + FN)`. A zero precision denominator
produces `null` precision, and a zero recall denominator produces `null` recall.
The paired case count is the number of completed mapped cases represented on
each side; paired coverage ensures both sides have the same cases and heads.

PRs excluded by the paired quality shift report remain listed with the same
reason. Unmapped case counts stay separate and do not contribute to the pooled
matched totals. Inputs are evaluated offline; this helper does not change
thresholds, persistence, or CLI output.

Run the focused test with:

```sh
pnpm --filter @ctr/evaluation exec vitest run --maxWorkers=1 test/matched-preset-rate-totals.test.ts
```
