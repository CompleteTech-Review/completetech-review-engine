# Preset cohort comparison

`comparePresetCohorts` in `packages/evaluation/src/preset-cohort-comparison.ts` is an
internal offline helper for comparing two distinct versioned presets built on
`combinedPresetMetricsReport` and the underlying caller-trusted receipt inputs. It is not
exported from `@ctr/evaluation`, performs no network or storage I/O, and does not rank
presets, select tolerances, or publish baselines.

## Input and validation

Supply `baseline` and `candidate` cohort selectors (corpus digest, agent, agent version,
preset, preset version, model, and model version) alongside the inputs accepted by
`combinedPresetMetricsReport`: `evaluations`, `mappings`, `observations`, `admissions`,
`publications`, `asOfMs`, and `deadlineMs`.

The helper rejects identical baseline and candidate selectors and rejects selectors that
do not match a group produced by `combinedPresetMetricsReport`. All receipt, digest,
mapping, cost observation, admission, and publication validation is inherited from
`combinedPresetMetricsReport`.

## Cohort and revision checks

Before exposing side-by-side metrics, the report records:

- Independent revision checks for `corpusDigest`, `agent`, `agentVersion`, `model`,
  `modelVersion`, and whether the preset name or version is distinct.
- Distinct baseline and candidate preset identities, preserving exact `preset` and
  `presetVersion` values.
- Incomplete runs per cohort (`incompleteRuns.baseline`, `incompleteRuns.candidate`,
  and `incompleteRuns.hasIncompleteRuns`).
- Completed case and head-set parity across both cohorts without quietly intersecting
  them: missing cases on either side, duplicate case IDs across completed receipts in
  the same cohort, case digest mismatches, head digest mismatches, missing PR mappings,
  and PR mapping mismatches.

When any check fails or either cohort has incomplete runs, `comparable` is `false`,
`reasons` lists every detected issue in sorted order, and `sideBySide` is `null`.

## Side-by-side metrics and missing observations

When `comparable` is `true`, `sideBySide` displays quality metrics, inline comments per
PR, actual cost, and first-review evidence for both presets. Missing observations remain
distinct from measured zero values:

- A missing actual cost observation leaves `cost.status` as `'not_measured'` and
  `cost.costPerPr` as `null`, whereas a complete set of zero-cost observations reports
  `cost.status` as `'measured'` with `totalActualMicros: 0`.
- First-review latency reports `status: 'not_measured'` when no durations are confirmed,
  `status: 'partial'` when admissions, pending items, or failures leave the cohort
  incomplete, and `status: 'measured'` when all completed cases have confirmed durations.
  A verified zero-duration publication appears as `durationsMs: [0]` with `'measured'`
  or `'partial'` status rather than being conflated with unknown latency.

Results are deterministic when input arrays are reordered.

## Limits

Inputs are caller-trusted and are not authenticated by this helper. Offline comparison
does not establish production spend, durable GitHub publication, regression thresholds,
or baseline approval.
