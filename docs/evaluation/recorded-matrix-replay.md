# Recorded matrix replay test

`packages/evaluation/test/recorded-matrix-replay.test.ts` exercises the offline handoff
from `runRecordedEvaluation` to `groupedReceiptReport` across a small synthetic matrix
of agent, preset, and model revisions (`reviewer-a@1 / standard@1 / synth-model@1`,
`reviewer-a@1 / strict@2 / synth-model@1`, and `reviewer-b@2 / strict@2 / synth-model@2`).

## What is exercised

- **Real replay scoring**: unlike `recorded-run.test.ts`, `../src/recorded-replay.js` is
  not mocked. Recordings are generated via `runMockReview` and `composeConsolidatedReview`
  and scored against exact synthetic matchers (`clean-case` and `blocker-case`).
- **In-memory store seam**: only `openEvaluationStore` from `@ctr/db` is replaced with
  an in-memory store. Each fenced `finish` payload (`tenantId`, `runId`, `epoch`,
  `outcome`, `results`) is captured and used to construct the `EvaluationReceipt` using
  the existing `evaluationDocumentDigest` conventions (including codepoint-sorted
  `results` for `evidenceDigest`).
- **Grouped totals**: the resulting receipts are passed to `groupedReceiptReport`, which
  verifies configuration digests, evidence digests, completed metrics, pooled counts,
  clean-case false-block rates, and inline comments per synthetic PR (`0` when
  `composeConsolidatedReview` is called without a `DiffPositionContext`, so findings
  remain summary-only).
- **Idempotent replay**: re-running an already completed run returns a receipt with
  `replayed: true` and the same `evidenceDigest`, does not call `finish` a second time,
  and produces identical totals in `groupedReceiptReport` when included alongside the
  original receipt.
- **Pre-persistence configuration binding**: a recording bound to `configA` submitted
  under `configB` fails before `begin` or `finish` is called, leaving no pending claim
  or committed receipt in the in-memory store.

## Fixture limitations

- **Synthetic data only**: all corpus cases, diffs, and recordings come from the local
  mock review pipeline (`runMockReview`). No real repository snapshots, live providers,
  or production model outputs are invoked.
- **No database or migrations**: the in-memory store does not execute SQL, Postgres
  transactions, row-level security, lease expiration, or migrations. PostgreSQL
  persistence is covered separately by `recorded-run.integration.test.ts` when enabled.
- **No measured cost or latency**: `timeToFirstReview` and `costPerPr` remain `null`
  with status `not_measured`. Synthetic `elapsedMs` values and mock token counts are not
  authoritative review latency or monetary cost measurements.
- **No public report changes**: `groupedReceiptReport` remains an internal module and
  is not changed or re-exported from the package root.
