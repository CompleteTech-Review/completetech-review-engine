# Recorded matrix preflight

`packages/evaluation/src/recorded-matrix-preflight.ts` provides an internal offline
preflight (`preflightRecordedMatrix`) for validating a bounded batch of
`RecordedRunRequest` objects before a caller starts persisting any run through
`runRecordedEvaluation`.

## Purpose

When running a matrix of recorded evaluations sequentially, a mismatched or malformed
final cell would otherwise only be discovered after earlier cells have already been
written to the evaluation store. `preflightRecordedMatrix` validates the full batch
upfront against an explicit inventory and returns owned, validated snapshots in
inventory order.

## Input assumptions

- **Trusted single-tenant inputs**: the caller must establish tenant authorization and
  supply a trusted `tenantId`, `corpus`, `expectedRuns` inventory, and `requests`
  array. Preflight verifies consistency across the supplied values; it does not
  authenticate providers or authorize tenants.
- **Bounded batch size**: `expectedRuns` must contain between `1` and
  `MAX_RECORDED_MATRIX_RUNS` (`32`) entries; `requests` may contain at most `32`
  entries.
- **Exact inventory coverage**: every `runId` in `expectedRuns` must be unique and
  appear exactly once in `requests`, with no missing or extra runs. Two distinct
  `runId`s may share the same `configurationDigest` and identical pins.
- **Database digest conventions**: input documents are validated and cloned via
  `evaluationDocumentDigest` before `structuredClone` so getters, symbols,
  non-enumerable properties, sparse arrays, and oversized documents are rejected.
- **Replay verification**: each request is checked against the trusted corpus
  (provenance and full snapshot digests), expected `configurationDigest`,
  `runnerVersion === 'ctr-eval/recorded-reference-v1'`, single-tenant recording
  ownership, and full `replayRecordedEvaluation` validation.

## Output and handoff

- Returns `RecordedRunRequest[]` containing owned snapshots ordered to match
  `expectedRuns`.
- Intended for passing directly into the existing `runRecordedEvaluation` path.
- Remains internal to `@ctr/evaluation` and is not re-exported from the package root.

## Non-goals and limitations

- Performs no storage, network, or provider work.
- Makes no atomicity claim: if a later persistence call fails, earlier persisted runs
  remain governed by the evaluation store's per-run semantics.
- Does not modify `runRecordedEvaluation`, `replayRecordedEvaluation`, or database
  schemas.
