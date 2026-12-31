# Mock evaluation runtime baseline binding

`runEvaluation` in `packages/evaluation/src/runtime.ts` now binds both the
current evaluation receipt and the baseline receipt to the invocation's
requested identities before reporting a preset label or a regression comparison.

## Runtime checks

- On both first completion (`store.finish`) and replay (`store.begin`), the
  returned `receipt` must match the requested `runId`, the computed
  `corpusDigest`, the computed `configurationDigest`, the canonical digest of
  `receipt.configuration`, and the requested baseline association
  (`request.baselineRunId ?? null`). Any mismatch throws the existing
  `EvaluationRuntimeError('conflict')` before `store.baseline` is called.
- Before calling `comparePrecision`, the receipt returned by `store.baseline`
  must not have the current run's `runId`, and must match the requested
  `baselineRunId`, the computed `corpusDigest`, the computed
  `configurationDigest`, and the canonical digest of `original.configuration`.
  Any mismatch throws the existing
  `EvaluationRuntimeError('invalid_baseline')`.
- If cancellation or timeout fires while `store.baseline` is pending, the
  runtime rejects a completed invocation with `EvaluationRuntimeError('cancelled')`
  (or `'timed_out'`) instead of reporting a comparison.

## Store assumptions

The runtime relies on the evaluation store implementation (`openEvaluationStore`
in `@ctr/db`) for:

- Tenant isolation (`tenant_id` scoping on `eval_runs` and `eval_results`) and
  row authenticity. These runtime checks verify internal binding consistency
  against the caller's request; they do not authenticate the backing database.
- Enforcing lease fencing (`epoch`) and atomic persistence of terminal outcomes
  and case results during `begin` and `finish`.
- Returning `completed` baseline rows whose stored `configuration` matches
  `configuration_digest` and respecting the supplied `AbortSignal` during
  baseline lookup.
- Persisting and checking immutable `evidenceDigest` values across retained case
  results.

## Scope

Recorded mode (`runRecordedEvaluation`), database schemas, the versioned
precision regression policy (`comparePrecision`), live evaluation, and the CLI
output shape are unchanged.
