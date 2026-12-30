# Recorded receipt consistency

`runRecordedEvaluation` verifies every `EvaluationReceipt` returned by the evaluation store on both fresh finish and replay before returning it to the caller.

## Checks performed

1. **Cancellation precedence**: If the caller aborted or the total deadline elapsed and the returned receipt has `outcome.status === 'completed'`, the runtime raises `cancelled` or `timed_out` before receipt consistency checks.
2. **Identity and epoch binding**:
   - `receipt.runId` must match the requested `runId`.
   - `receipt.corpusDigest` must match the digest of the snapshotted `corpus.provenance`.
   - `receipt.configurationDigest` must match the digest of the snapshotted `configuration`.
   - On a fresh finish claim (`claim.kind === 'claimed'`), `receipt.epoch` must match `claim.epoch`. A valid terminal retry returned by `store.finish` with `replayed: true` and the same epoch passes.
3. **Canonical ordering and digest binding**:
   - `receipt.results` must be an array of rows with string `caseId` values in strictly ascending `caseId` order, matching the store's canonical ordering (`ORDER BY case_id COLLATE "C"`).
   - `evaluationDocumentDigest({ outcome: receipt.outcome, results: receipt.results })` must equal `receipt.evidenceDigest`. Any non-canonical value (such as a getter or non-enumerable field) raises `conflict`.
4. **Scored evidence comparison for completed outcomes**:
   - When `receipt.outcome.status === 'completed'`, the receipt's digest must also equal the digest of `{ outcome: replay.outcome, results: expectedResults }` where `expectedResults` is sorted by `caseId`.
   - Valid stopped outcomes (`failed`, `cancelled`, `timed_out`) are preserved when their identity, canonical ordering, and self-consistent `evidenceDigest` match.

## Failure behavior

Every consistency mismatch raises `EvaluationRuntimeError('conflict')` without calling `store.finish` again or rewriting committed results. No schema or scoring behavior changes.
