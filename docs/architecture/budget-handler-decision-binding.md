# Budget handler decision binding

`createBudgetNodeHandler` snapshots its trusted inputs when the handler is
created, rather than reading the caller's mutable `options` object on every
dispatch.

## Snapshot lifetime

At creation time, the handler captures:

- `runId` and `nodeId` from `options`
- `decision.runId`, `decision.nodeId`, and `decision.maxCostMicrousd`
- the parsed spend gate returned by `SpendGateDecisionSchema.parse(decision.gate)`,
  so subsequent edits to the caller's gate object or `reasons` array cannot
  change an allowed or exhausted decision
- a copied `Map` of `{ id, required }` entries from `pendingRoster`, after
  checking that the array is dense and that IDs are nonempty, unique, and have
  explicit boolean requirements

If reading the decision, parsing the spend gate, or validating the pending
roster fails at creation time (including sparse arrays or duplicate stage IDs),
the failure is retained and thrown when the handler is dispatched, preserving
the existing `handler_failed` dispatch contract and check ordering.

The snapshot lives for the lifetime of the returned closure and is never
refreshed from the original `options`. A stopped run therefore stays stopped,
retains completed findings, and preserves required-stage incompleteness even if
the caller mutates the original gate, decision binding, or roster afterward.

## Per-dispatch state

Dependency outputs are not captured at creation time. Each dispatch reads its
own `dependencies`, validates that every dependency ID is in the snapshotted
roster, checks that each `findings` array is dense, and builds a fresh stage
projection for `decideWorkflowBudgetStop`. Repeated dispatches of the same
handler therefore keep dependency findings isolated from one another.

## Scope and limits

This change keeps the existing spend calculation, node configuration
(`exhaustion: stop_optional`), and caller trust boundary in
[budget-node-handler.md](budget-node-handler.md). It does not add reservation,
payment, distributed cap enforcement, or database work.
