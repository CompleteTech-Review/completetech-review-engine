# Finish readiness presentation

This note describes the offline integration test in
`apps/worker/test/finish-readiness-presentation.test.ts` that exercises
`dispatchWorkflowNode` with opt-in `finish` derivation and passes its output
and the same `AgentDecision` into `createShipReadySummary`.

## What the test covers

- **Approved baseline**: a pinned workflow graph, completion ledger, and direct
  predecessor outputs produce an `approved` `WorkflowStateDecision` and a
  schema-valid `ShipReadySummary` with `blocking: false`,
  `requiresHuman: false`, and explicit required and optional specialist
  coverage.
- **Simultaneous gaps under precedence**: when a required specialist fails or
  is missing alongside failed or missing required tools, the summary narrative
  mirrors the precedence-selected workflow reason while `blockers` and
  `incomplete` continue to report every unresolved tool and specialist gap.
- **Human-review flags**: missing required work (`incomplete`) and explicit
  `humanReviewRequested` (`human_review`) both preserve `blocking: true` and
  `requiresHuman: true`.
- **Reproduced blocker and sanitization**: a `test_reproduced` blocker finding
  is retained in `blockers` (and yields `changes_requested` when required work is
  complete). Synthetic untrusted display text in finding IDs, tool names, and
  specialist IDs (HTML tags, `@`-mentions, and fenced code markers) is
  sanitized in the serialized summary.
- **Identity mismatch fails closed**: if a direct predecessor output carries a
  different `agentId` than its `specialistOutputs` mapping,
  `dispatchWorkflowNode` rejects with `Specialist result identity or status
mismatch` before any `WorkflowStateDecision` exists to feed into
  `createShipReadySummary`.

## Scope and boundaries

- Local fixtures only: no model generation, UI changes, database/Temporal/S3
  services, or GitHub publication are exercised.
- The test does not modify production code.
