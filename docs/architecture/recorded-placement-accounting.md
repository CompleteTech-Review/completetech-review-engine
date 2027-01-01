# Recorded placement accounting

`auditRecordedInlineNoiseBudget` captures its inputs once before replaying or
counting per-case noise budget placement. Previously it passed the caller's
`records` array to `replayRecordedEvaluation`, then iterated `records` again to
index per-case counts, and re-hashed `corpus.provenance` and `configuration` at
the end. A changing array entry or reused mutable object could therefore associate
an accepted replay with a different `configuredCap` or placement breakdown.

## Snapshot and validation contract

Using the same document validation and copying conventions as
`runRecordedEvaluation`:

- `configuration` and `corpus.provenance` are validated and digested with
  `evaluationDocumentDigest`, then cloned with `structuredClone`. The captured
  digests are returned directly in `RecordedNoiseBudgetAudit`.
- The remaining `corpus` content is cloned with `structuredClone`.
- `records` must be an array whose length matches `capturedCorpus.cases.length`
  within the bounded range of 1 to 32 cases; otherwise the audit throws
  `Error('Recorded evaluation invalid input')`.
- Each entry in `records` is shallow-copied once from its array index, and its
  `result` and `publication` documents are validated with
  `evaluationDocumentDigest` and cloned with `structuredClone`.
- Both `replayRecordedEvaluation` and the post-replay per-case placement lookup
  read exclusively from the captured snapshot.

The existing `RecordedNoiseBudgetAudit` result shape and error contract are
preserved: structural/count mismatches throw
`Error('Recorded evaluation invalid input')`, and document validation failures
(getters, proxies, non-JSON values, or oversized documents) throw
`EvaluationStoreError('invalid_input')`. Scoring, selection, and storage are
unchanged.

## Limits

- This audit verifies offline recorded dry-run publications only. It does not
  execute models, publish to GitHub, or persist evaluation runs.
- Callers remain responsible for trusting the supplied corpus and recordings and
  for authorizing tenant access.
- `structuredClone` snapshots plain data once per audit call; it does not freeze
  the caller's original objects after the call returns.
