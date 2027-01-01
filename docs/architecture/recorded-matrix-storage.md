# Recorded matrix storage replay

`packages/evaluation/test/recorded-matrix-storage.integration.test.ts` runs the
synthetic clean and expected-finding cases through `runRecordedEvaluation` for
three versioned agent, preset, and model configurations. It reads each receipt
back from the owned PostgreSQL evaluation store and sends those receipts to
`groupedReceiptReport`. The assertions check exact case IDs, per-case score
counts, configuration grouping, and aggregate totals. One recording deliberately
adds a blocker finding to a clean case; another misses the expected blocker.

Replaying a run with the same inputs returns the durable receipt and is counted
once in the grouped report. A changed recording under that run ID conflicts, and
a store read confirms that the first receipt remains intact.

This local replay demonstrates the persistence and reporting path against a
disposable PostgreSQL fixture using synthetic recordings. It does not measure
live agent or provider quality, production database behavior, monetary cost, or
time to first review. Those baselines and production authorization remain
unverified; hosted integration checks are also still required.
