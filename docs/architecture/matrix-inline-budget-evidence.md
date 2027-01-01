# Recorded matrix inline budget evidence

`matrixInlineBudgetEvidence` in `packages/evaluation/src/matrix-inline-budget-evidence.ts`
combines recorded matrix preflight with the single-recording inline noise budget
audit. It validates the whole supplied matrix once, then reports each run in expected
inventory order with its run ID, corpus and configuration digests, recorded case
count, and aggregate evaluated, capped, inline, and summary-only occurrence counts.

Each run remains a distinct observation even when multiple run IDs pin the same
configuration digest. The denominator is recorded cases and finding occurrences;
it is not a count of unique pull requests. Repeated recordings of the same pull
request therefore contribute again to each run's counts.

Preflight replay validates each recording before auditing. The audit reconciles
published inline counts with replayed case results by case ID. Any invalid matrix
cell rejects the call, so callers receive no partial report. The helper is offline
and internal to `@ctr/evaluation`; it does not persist results, execute live reviews,
select thresholds, or make an exit-gate decision.
