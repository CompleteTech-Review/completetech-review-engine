# Findings-only predecessor handoff

`buildFindingsOnlyPredecessorContext` is an internal offline composition boundary
in `@ctr/review`. Whereas `buildWorkflowTurnContext` checks tenant, run, and head
binding on an already assembled finding record set, this handoff validates each
independently supplied predecessor batch before combining findings and delegating
to `buildWorkflowTurnContext` in `findings-only` mode.

## Contract

For every turn, the caller supplies `binding`, `base`, `turn`, `budgetBytes`, and
an array of `predecessors` batches (`{ nodeId, binding, findings }`).

- `turn.dependsOn` must contain unique node IDs and must not reference `turn.id`.
- Each predecessor batch must correspond to a declared dependency, appear at most
  once, and carry the exact same `tenantId`, `runId`, and `headSha` as the turn.
- Every finding record is validated with `FindingSchema.strict()` and must match
  the turn's `headSha`. Unknown fields, including `transcript`, are rejected on
  the top-level input, on each predecessor batch, and on each finding record.
- Missing declared predecessors, duplicate batches, unrelated batches, stale
  bindings, and duplicate or conflicting finding `id` values are rejected.
- Completed empty batches (`findings: []`) and turns with zero declared
  dependencies are accepted.
- Validated findings are emitted in `turn.dependsOn` order regardless of batch
  completion order. Inputs are never mutated, and the caller receives the frozen
  `{ encodedContext, byteLength }` result produced by `buildWorkflowTurnContext`.
- Exact UTF-8 byte budgets and the 1,000-record combined maximum are enforced by
  `buildWorkflowTurnContext` without truncation.

## Scope and boundaries

This helper performs pure offline validation and ordering only. It does not
authenticate predecessor provenance, prove that a predecessor ran, fetch live
data, invoke models, persist snapshots, or change fresh/continued context paths,
graph schemas, public package exports, or publication behavior.
