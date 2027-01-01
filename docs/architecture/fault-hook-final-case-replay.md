# Fault-hook final-case replay

`assessFaultHookFinalCaseReplay` is an internal offline helper in
`packages/review/src/fault-hook-final-case-replay.ts`. It binds caller-supplied
`PositionedFaultHookObservation` records to a caller-confirmed final attempt per
`(testCaseId, expectedOperation)` pair and delegates assessment of only the
selected observations to `assessFaultHookPhaseOrder`.

## Behavior

- Validates bounded inputs (`finalAttempts` up to 500, `evidence` up to 1000)
  with strict schemas and non-negative safe integer `sequencePosition` values.
- Checks `tenantId`, `installationId`, `repositoryId`, and `headSha` across
  the finding and every input observation before selecting attempts, so stale
  evidence in an earlier unselected attempt still fails with a scope mismatch.
- Rejects conflicting or duplicate selections for the same
  `(testCaseId, expectedOperation)` pair.
- Matches opaque `attemptId` values strictly by equality against the confirmed
  selection; array arrival order and numeric ID comparisons are never used.
- Keeps superseded attempts and unselected cases out of the projected snapshot,
  so `evidenceRefs`, `attemptResults`, `reproducedAttempts`, `card`, and
  `summary` reflect only the selected final attempts.
- Returns deterministic, sorted diagnostics (`selectedAttempts`,
  `supersededEvidenceRefs`, `excludedEvidenceRefs`) using locale-independent
  code-unit order.

## Limits

- This helper does not execute fault hooks, contact CI systems, or verify
  source provenance. The caller remains responsible for authenticating inputs
  and confirming which attempt is final for each test case and expected
  operation.
- Under the existing `assessResilienceGuardFaultHookResults` contract, a
  single evaluated recovery observation (`passed` or `failed`) in a complete,
  properly ordered selected attempt counts as reproduced; this replay helper
  does not alter that projection rule.
- Package exports and live review execution remain unchanged.
