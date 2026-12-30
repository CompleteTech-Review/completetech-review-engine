# Offline first-review preset evidence

`firstReviewPresetEvidence` in `packages/evaluation/src/first-review-preset-evidence.ts`
adds offline first-review samples to the existing `groupedReceiptReport` groups. The
caller supplies recorded receipt/configuration pairs, synthetic admission observations,
verified publication observations, an observation cutoff, and a deadline. It performs
no collection or network access and does not change stored evaluation metrics.

Each admission and publication carries the recorded run ID, case ID, corpus digest,
configuration digest, and head digest. The function first runs the existing grouped
receipt validator, then checks each admission against its run and retained case result.
Publications must match an admission exactly and be marked verified. Duplicate replay
receipts are handled by the grouped report. Publication retries are deduplicated by
receipt ID and the earliest receipt observed by the cutoff supplies the duration.
Conflicting bindings, unknown runs/cases, wrong heads, and times before admission are
rejected. Case names can therefore recur in separate presets without crossing groups.

`firstReview.sampleCount` counts supplied admissions; `durationsMs` is sorted ascending.
Admissions with no verified publication by the cutoff are pending unless a supplied
failure time is at or before the cutoff. `late` overlaps completed, pending, and failed
samples: a completed sample is late when its duration exceeds the deadline, and an
unfinished sample is late when its age exceeds the deadline. Empty publication groups
have an empty duration list. Recorded `elapsedMs`, replay completion, and dry-run
completion are never used as first-review evidence.

These inputs are synthetic/offline evidence, not production admission or GitHub receipt
verification. The caller is responsible for the trustworthiness of supplied observations
and for tenant isolation. This does not satisfy the durable receipt contract or production
telemetry requirement in `docs/operations/runtime-slos.md` and does not change the SLO.
