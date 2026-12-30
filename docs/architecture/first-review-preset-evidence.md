# Offline first-review preset evidence

`firstReviewPresetEvidence` in `packages/evaluation/src/first-review-preset-evidence.ts`
adds offline first-review samples to the existing `groupedReceiptReport` groups. The
caller supplies recorded receipt/configuration pairs, synthetic admission observations,
verified publication observations, an observation cutoff, and a deadline. It performs
no collection or network access and does not change stored evaluation metrics.

The input container is checked for its exact data-property shape, dense arrays, and
safe cutoff/deadline values. Admissions and publications are independently checked
with the canonical bounded JSON encoder; receipt rows continue through
`groupedReceiptReport`, which owns receipt and replay validation. The container as a
whole is deliberately not encoded as one database document: a valid batch may exceed
the database encoder's 131072-byte single-document limit while each receipt and
observation remains individually bounded. This is an offline aggregation contract and
does not raise or alter any database storage limit.

Each admission and publication carries the recorded run ID, case ID, corpus digest,
configuration digest, and head digest. The function first runs the existing grouped
receipt validator, then checks each admission against its run and retained case result.
Publications must match an admission exactly and be marked verified. Every admission
must be at or before `asOfMs`; a later admission is rejected, so no sample can have a
negative age. Duplicate replay receipts are handled by the grouped report. Publication
retries are deduplicated by receipt ID, and only retries published at or before the
cutoff count; the earliest such receipt supplies the duration. A future retry for an
already admitted case remains valid evidence input but does not count yet. Conflicting
bindings, unknown runs/cases, wrong heads, times before admission, and admissions after
the cutoff are rejected. Case names can therefore recur in separate presets without
crossing groups.

`firstReview.sampleCount` counts supplied admissions; `durationsMs` is sorted ascending.
Admissions with no verified publication by the cutoff are pending unless a supplied
failure time is at or before the cutoff. `late` overlaps completed, pending, and failed
samples: a completed sample is late when its duration exceeds the deadline, and an
unfinished sample is late when its age exceeds the deadline. A duration or age exactly
at the deadline is not late. Empty publication groups have an empty duration list.
Recorded `elapsedMs`, replay completion, and dry-run completion are never used as
first-review evidence.

The offline tests cover admission at and after the cutoff, future publication retries,
mixed preset groups, and the exact late-deadline boundary. They do not exercise live
GitHub publication, durable receipt storage, or production telemetry. These inputs are
synthetic/offline evidence, not production admission or GitHub receipt verification. The
caller is responsible for the trustworthiness of supplied observations and for tenant
isolation. This does not satisfy the durable receipt contract or production telemetry
requirement in `docs/operations/runtime-slos.md` and does not change the SLO.
