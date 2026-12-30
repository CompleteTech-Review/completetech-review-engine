# Recorded inline comment metrics

`recorded-matrix-replay.test.ts` exercises the complete offline recorded evaluation
path with synthetic mock reviews. It composes publications using snapshot-bound
`DiffPositionContext` evidence, passes them through `runRecordedEvaluation`, and
aggregates the resulting committed receipts with `groupedReceiptReport`. The
evaluation storage boundary is replaced by an in-memory implementation whose
`finish()` builds the receipt in the test. Replay validation, scoring, and report
aggregation use the real evaluation code; this test does not exercise the receipt
builder in `packages/db/src/evaluation-store.ts`.

The matrix compares a positioned inline publication with a summary-only publication
and a positioned publication whose policy budget is zero. Assertions cover committed
per-case inline counts, pooled comments per synthetic PR across unequal case counts,
preset separation, and exact replay deduplication. Mutated publication locations and
finding links are rejected before a storage claim is made.

The diff snapshots and review results are synthetic, so this proves offline plumbing
and scoring behavior only. It does not establish correctness against live GitHub
diffs, provider execution, production storage, timing, monetary cost, or benchmark
quality. Time-to-first-review and cost-per-PR remain explicitly unmeasured.
