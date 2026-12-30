# Offline pooled discipline precision and recall by preset group

`disciplinePresetDetection` in
`packages/evaluation/src/discipline-preset-detection.ts` is a private offline
reporting helper (not exported from `packages/evaluation/src/index.ts`). It
complements `disciplinePresetRates` (which reports false-block rates) by pooling
ordinary finding counts — true positives, false positives, and false negatives —
per discipline within each versioned
`(agent, agentVersion, preset, presetVersion, model, modelVersion)` group.

## Behavior

- Calls `disciplineReceipts` on each supplied corpus batch to reuse its input
  validation, corpus digest check, `groupedReceiptReport` receipt validation,
  and replay deduplication.
- Scores each unique completed receipt with `disciplineCorpusMetrics`.
- Rejects conflicting discipline assignments for the same corpus identity across
  batches, even when run IDs differ.
- Rejects conflicting run IDs within a batch and across batches; exact replays
  count once.
- Keeps distinct corpus identities (`id`, `revision`, `digest`) separate even
  when configuration labels match.
- Keeps different `agentVersion`, `presetVersion`, or `modelVersion` values
  separate even when they share a preset or model name.
- Pools `truePositives`, `falsePositives`, and `falseNegatives` across all
  completed runs in each `(corpus, group, discipline)` bucket before dividing.
  It never averages per-run rates.
- Preserves both denominators (`precisionDenominator = truePositives +
falsePositives` and `recallDenominator = truePositives + falseNegatives`).
- Returns `precision: null` when `precisionDenominator` is `0` and
  `recall: null` when `recallDenominator` is `0`.
- Preserves failed, cancelled, timed-out, and incomplete runs in
  `incompleteRuns` outside `completedRuns`, `completedRunIds`, and measured
  discipline totals.
- Sorts groups, disciplines, configuration digests, completed run IDs, and
  incomplete runs deterministically so permuted inputs yield the same report.

## Synthetic example

In `packages/evaluation/test/discipline-preset-detection.test.ts`, two synthetic
completed runs share `review-corpus` (`v1`) and one configuration group:

- **Run 1:** `api` has `1 TP, 0 FP, 0 FN` (`precision = 1.0`, `recall = 1.0`);
  `web` has `2 TP, 2 FP, 6 FN` (`precision = 0.5`, `recall = 0.25`).
- **Run 2:** `api` has `1 TP, 8 FP, 4 FN` (`precision = 1/9`, `recall = 0.2`);
  `web` has `0 TP, 0 FP, 0 FN` (both denominators `0`).

Pooling before dividing yields:

| Discipline | TP  | FP  | FN  | Precision denominator | Recall denominator | Precision | Recall |
| ---------- | --- | --- | --- | --------------------- | ------------------ | --------- | ------ |
| `api`      | 2   | 8   | 4   | 10                    | 6                  | `0.2`     | `2/6`  |
| `web`      | 2   | 2   | 6   | 4                     | 8                  | `0.5`     | `0.25` |

Averaging per-run `api` rates would give an incorrect precision of
`(1 + 1/9) / 2` and recall of `0.6`. On a clean case with two advisory false
positives (`0 TP, 2 FP, 0 FN`), the advisory noise enters
`precisionDenominator` (`2`, so `precision = 0`) while `recallDenominator` is
`0` (`recall = null`).

## Trust assumptions and scope

- The caller supplies records from a single trusted tenant, an independently
  sourced corpus identity (`id`, `revision`, `digest`), and its complete
  case-to-discipline assignment list.
- Like `disciplineReceipts` and `disciplinePresetRates`, this helper validates
  consistency among supplied records; it does not authenticate the corpus,
  assignments, receipt writer, or provider execution claims.
- It performs no network, storage, provider, or agent calls. Blocking precision,
  storage, external baselines, and floor or merge-gate decisions are outside its
  scope.
- Tests use synthetic recorded receipts only.
