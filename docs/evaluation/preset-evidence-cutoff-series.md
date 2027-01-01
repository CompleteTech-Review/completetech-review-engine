# Preset evidence cutoff series

`packages/evaluation/test/preset-evidence-cutoff-series.test.ts` exercises
`combinedPresetMetricsReport` across a series of `asOfMs` observation cutoffs on
one frozen synthetic batch with `deadlineMs = 100`.

## Synthetic batch

Two versioned groups share the same corpus digest, agent, preset name, and model,
separated by `presetVersion`:

- **Version `1`**: one completed run (plus a duplicate receipt with
  `replayed: true`) containing four cases—an on-time publication with a retry and
  zero recorded cost, a future failure (`failedAtMs = 250`), a late publication
  (`publishedAtMs = 300`) that confirms after its failure timestamp
  (`failedAtMs = 260`), and a completed case with no admission—plus one failed
  incomplete run.
- **Version `2`**: one replayed completed run with two cases, both with zero
  recorded cost (`totalActualMicros: 0`, `costPerPrStatus: 'measured'`), one
  on-time publication with a retry and one publication 1 ms past the deadline.

## Verified invariants

- Stepping `asOfMs` across `120, 179, 180, 200, 201, 220, 221, 249, 250, 260,
299, 300, 320` matches hand-calculated `pending`, `failed`, `late`, and sorted
  `durationsMs` inventories at every exact deadline, failure, and confirmation
  boundary.
- Replayed receipts are deduplicated, later publication retries do not replace
  the earliest confirmed timestamp, and a confirmation arriving after a failure
  moves the case from `failed` to confirmed while preserving `late` when the
  duration exceeds `deadlineMs`.
- Quality metrics, cost coverage, `costPerPr`, `incompleteRuns`, and
  `missingAdmissionCount` remain identical across all cutoffs and when every
  input array is reversed.
- Zero recorded cost remains `measured` with `totalActualMicros: 0`.
- Setting `asOfMs` 1 ms before an admission (`119`) is rejected.

## Scope

This note covers synthetic offline evidence only. It does not change production
metrics, recorded baselines, or SLOs, and it does not validate live spend,
durable publication, or maintainer thresholds.
