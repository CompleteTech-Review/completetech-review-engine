# Preset latency coverage

`firstReviewPresetEvidence` in `packages/evaluation/src/first-review-preset-evidence.ts`
now reports `missingAdmissionCount` on each group alongside `firstReview`. The count
identifies how many completed `(runId, caseId)` pairs in the group lack a matching
independently supplied admission record.

## Semantics

- **Pinned grouping and deduplication.** Groups use the same key as
  `groupedReceiptReport` (corpus digest and agent, preset, and model names and
  versions), so multiple timeout variants share one group. Repeated replay receipts
  for the same run ID are deduplicated before counting.
- **Exact run/case binding.** A completed pair is counted as covered only when an
  admission matches its `runId`, `caseId`, `corpusDigest`, `configurationDigest`,
  and `headDigest`. Identical case IDs in different runs are tracked separately.
- **Incomplete runs excluded.** Incomplete runs (`failed`, `cancelled`, `timed_out`,
  `incomplete`) do not contribute to `missingAdmissionCount`, and an admission bound
  to an incomplete run does not offset a missing admission on a completed run in the
  same group.
- **Existing fields preserved.** `firstReview` (`sampleCount`, `pending`, `failed`,
  `late`, `durationsMs`), `timeToFirstReview` (`null`), and `timeToFirstReviewStatus`
  (`'not_measured'`) retain their existing behavior.
- **Order independence.** Reordering receipts, admissions, or publications yields the
  same output.
- **No inferred latency.** Recorded replay `elapsedMs` is never used as a start time
  or duration, and absent admissions are never treated as zero duration.

## Offline limits

This reporting stays strictly offline and performs no database, GitHub, or telemetry
calls. The caller must supply authentic, tenant-isolated receipts, admissions, and
verified publication observations. A complete count of supplied offline admissions does
not establish live production delivery, durable receipt storage, or compliance with
runtime SLOs. Full §18A live metrics and the M1 baseline still require evaluation
maintainers to supply agent, preset, and model results from `#409`.
